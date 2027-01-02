import {
  type AgentMessageTarget,
  type AgentRuntimeCatalog,
  GOAL_SLASH_COMMAND,
  type SkillDescriptor,
  type SlashCommandDescriptor,
} from "@openducktor/contracts";
import {
  type AgentMessageTextToken,
  type AgentUserMessagePart,
  agentMessagePartsFromText,
  detectAgentFileReferenceKind,
  findAgentMessageTextTokens,
} from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { SessionDirectoryError } from "./session-directory-service";

/** The harness and the working directory that resolve the references of a message. */
export type MessageReferenceTarget = Pick<
  AgentMessageTarget,
  "runnerId" | "workspaceId" | "runtimeKind" | "runtimeProfileId" | "workingDirectory"
>;

/** A file or folder in a working directory, by its path from that directory. */
export type WorkingDirectoryEntry = { readonly path: string; readonly directory: boolean };

export type SessionMessagePartsDependencies = {
  /** The commands and skills of the runtime of a session. */
  readonly loadCatalog: (
    target: MessageReferenceTarget,
  ) => Effect.Effect<AgentRuntimeCatalog, SessionDirectoryError>;
  /**
   * The file or folder that a path names inside a working directory, or null when it does not
   * exist there or leaves it.
   */
  readonly findEntry: (
    workingDirectory: string,
    path: string,
  ) => Effect.Effect<WorkingDirectoryEntry | null, SessionDirectoryError>;
};

const isGoalTrigger = (trigger: string): boolean =>
  trigger.toLowerCase() === GOAL_SLASH_COMMAND.trigger;

/** The catalog list of a surface, or a failure that tells the agent why tokens cannot resolve. */
const surfaceList = <Item>(
  surface:
    | { status: "available"; catalog: Item }
    | { status: "failed"; message: string }
    | undefined,
  label: string,
): Effect.Effect<Item | null, HostValidationError> => {
  if (surface === undefined) return Effect.succeed(null);
  if (surface.status === "available") return Effect.succeed(surface.catalog);
  return Effect.fail(
    new HostValidationError({
      field: "message",
      message: `The ${label} of the receiving session cannot load, so the message cannot use them: ${surface.message}`,
    }),
  );
};

/**
 * The parts of a message that an agent sends to a session. `/command` at the start, `$skill`, and
 * `@path` become references when the receiving session has them: `/goal`, a command or a skill of
 * its runtime, or a file or folder in its working directory. Other tokens stay text, as written.
 */
export const sessionMessageParts = (
  deps: SessionMessagePartsDependencies,
  target: MessageReferenceTarget,
  message: string,
): Effect.Effect<AgentUserMessagePart[], SessionDirectoryError | HostValidationError> =>
  Effect.gen(function* () {
    const tokens = findAgentMessageTextTokens(message);
    if (tokens.length === 0) return [{ kind: "text", text: message }];
    const needsCommands = tokens.some(
      (token) => token.kind === "slash_command" && !isGoalTrigger(token.trigger),
    );
    const needsSkills = tokens.some((token) => token.kind === "skill_mention");
    const catalog = needsCommands || needsSkills ? yield* deps.loadCatalog(target) : null;
    const commands: readonly SlashCommandDescriptor[] = needsCommands
      ? ((yield* surfaceList(catalog?.slashCommands, "commands"))?.commands ?? [])
      : [];
    const skills: readonly SkillDescriptor[] = needsSkills
      ? ((yield* surfaceList(catalog?.skills, "skills"))?.skills ?? [])
      : [];
    const paths = [
      ...new Set(tokens.flatMap((token) => (token.kind === "file_reference" ? [token.path] : []))),
    ];
    const entries = new Map(
      yield* Effect.forEach(
        paths,
        (path) =>
          deps
            .findEntry(target.workingDirectory, path)
            .pipe(Effect.map((entry) => [path, entry] as const)),
        { concurrency: "unbounded" },
      ),
    );
    const partOf = (token: AgentMessageTextToken): AgentUserMessagePart | null => {
      if (token.kind === "slash_command") {
        if (isGoalTrigger(token.trigger))
          return {
            kind: "slash_command",
            command: { ...GOAL_SLASH_COMMAND, hints: [...GOAL_SLASH_COMMAND.hints] },
          };
        const command = commands.find(({ trigger }) => trigger === token.trigger);
        return command ? { kind: "slash_command", command } : null;
      }
      if (token.kind === "skill_mention") {
        const skill = skills.find(({ name }) => name === token.name);
        return skill ? { kind: "skill_mention", skill } : null;
      }
      const entry = entries.get(token.path);
      if (!entry) return null;
      const name = entry.path.split("/").at(-1) ?? entry.path;
      return {
        kind: "file_reference",
        file: {
          id: entry.path,
          path: entry.path,
          name,
          kind: detectAgentFileReferenceKind({
            filePath: entry.path,
            isDirectory: entry.directory,
          }),
        },
      };
    };
    return agentMessagePartsFromText(message, tokens, partOf);
  });
