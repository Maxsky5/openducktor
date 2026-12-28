import type {
  AgentMessageTarget,
  AgentSessionHistoryMessage,
  AgentSessionLiveRef,
  AgentSessionScope,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import { runtimeQueryError, type RuntimeQueryError } from "../../ports/runtime-query-error";
import type {
  RuntimeQueryReadPort,
  RuntimeQuerySessionAccess,
} from "../../ports/runtime-query-read-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskReader } from "../../ports/task-repository-ports";
import { workspaceNotConfigured } from "../workspaces/shared-repo-settings-reads";
import {
  readInheritedItems,
  type ReadInheritedHistory,
} from "../agent-sessions/runtime-handoff-history";
import { readHistoryTurns } from "./session-history-turn-reads";
import { applySavedTurns } from "./session-history-saved-turns";
import type { QueryInput } from "./runtime-query-scope";

export type AgentRuntimeQueryDependencies = {
  /** The reads of the runtime adapters of the runner. Each read is one runner operation. */
  reads: RuntimeQueryReadPort;
  settingsConfig: Pick<SettingsConfigPort, "readRepoConfig">;
  sessionTurns: Pick<AgentSessionTurnStorePort, "listTurns">;
  taskReader: Pick<TaskReader, "getTaskMetadata">;
  isAcceptedHandoffMember?:
    | ((ref: AgentSessionLiveRef, scope: AgentSessionScope) => boolean)
    | undefined;
  isStagedHandoffMember?: ((ref: AgentMessageTarget) => boolean) | undefined;
  projectHandoffHistory?: (
    input: Parameters<AgentRuntimeQueryPort["loadSessionHistory"]>[0],
    history: AgentSessionHistoryMessage[],
  ) => Effect.Effect<AgentSessionHistoryMessage[], HostError>;
};

type QueryMethod = keyof AgentRuntimeQueryPort;
type LoadSessionHistory = AgentRuntimeQueryPort["loadSessionHistory"];
type StagedHandoffHistoryInput = Parameters<LoadSessionHistory>[0] & AgentMessageTarget;
type AgentRuntimeQueryService = AgentRuntimeQueryPort & {
  /** Recovery must inspect native input before applying its journal cursor. */
  loadVerificationHistory: LoadSessionHistory;
  /** One message of the runtime history, or null when the history does not have it. */
  loadSessionMessage: (
    input: Parameters<LoadSessionHistory>[0],
    messageId: string,
  ) => Effect.Effect<AgentSessionHistoryMessage | null, RuntimeQueryError>;
  loadInheritedHistory: ReadInheritedHistory<Parameters<LoadSessionHistory>[0]>;
  loadStagedHandoffHistory: (input: StagedHandoffHistoryInput) => ReturnType<LoadSessionHistory>;
};

/**
 * The runtime reads of the server. The runner runs each read in one operation under the worktree
 * read gate, and checks its runtime binding again after it. The server reads its own data for the
 * read: the saved workspace, the session records of the task, and the saved turns of a history.
 */
export const createAgentRuntimeQueryService = (
  dependencies: AgentRuntimeQueryDependencies,
): AgentRuntimeQueryService => {
  /** Requires the saved workspace of a read. The runner reads the checkout of the workspace. */
  const requireWorkspace = (method: QueryMethod, input: QueryInput) =>
    dependencies.settingsConfig.readRepoConfig(input.workspaceId).pipe(
      Effect.filterOrFail(
        (saved) => saved !== null,
        () => workspaceNotConfigured(input.workspaceId),
      ),
      Effect.mapError((cause) =>
        runtimeQueryError(
          method,
          input,
          "scope_mismatch",
          "The checkout of the selected workspace is missing or inaccessible. Check the workspace folder.",
          cause,
        ),
      ),
    );

  /** The server data of the session check of a read. A read in a task gets its session records. */
  const sessionAccess = (
    method: QueryMethod,
    input: QueryInput,
  ): Effect.Effect<RuntimeQuerySessionAccess, RuntimeQueryError> => {
    const scope = input.sessionScope;
    if (
      scope?.kind !== "workflow" ||
      input.externalSessionId === undefined ||
      input.workingDirectory === undefined
    )
      return Effect.succeed({ kind: "direct" });
    const ref = {
      ...input,
      externalSessionId: input.externalSessionId,
      workingDirectory: input.workingDirectory,
    };
    if (dependencies.isAcceptedHandoffMember?.(ref, scope))
      return Effect.succeed({ kind: "task", acceptedHandoff: true, records: [] });
    return dependencies.taskReader
      .getTaskMetadata({ workspaceId: scope.workspaceId, taskId: scope.taskId })
      .pipe(
        Effect.map(({ agentSessions }) => ({
          kind: "task" as const,
          acceptedHandoff: false,
          records: agentSessions,
        })),
        Effect.mapError((cause) =>
          runtimeQueryError(
            method,
            input,
            "scope_mismatch",
            "Cannot read this task's session ownership records. Reload the task.",
            cause,
          ),
        ),
      );
  };

  /** Runs a read after the server checks and reads that it needs. */
  const read = <Value>(
    method: QueryMethod,
    input: QueryInput,
    runnerRead: (access: RuntimeQuerySessionAccess) => Effect.Effect<Value, RuntimeQueryError>,
  ): Effect.Effect<Value, RuntimeQueryError> =>
    requireWorkspace(method, input).pipe(
      Effect.andThen(sessionAccess(method, input)),
      Effect.flatMap(runnerRead),
    );

  const readHistory = (input: Parameters<LoadSessionHistory>[0]) =>
    read("loadSessionHistory", input, (access) =>
      // The saved turns are server data, so their read runs beside the runner read. A failure of
      // the turns comes after a failure of the runner read.
      Effect.all(
        {
          native: dependencies.reads.loadSessionHistory(input, access),
          turns: Effect.result(
            readHistoryTurns(dependencies.sessionTurns, {
              runnerId: input.runnerId,
              runtimeKind: input.runtimeKind,
              externalSessionId: input.externalSessionId,
            }),
          ),
        },
        { concurrency: 2 },
      ),
    );

  const visibleHistory = (
    input: Parameters<LoadSessionHistory>[0],
    {
      native: { history, exposesCompletionState },
      turns,
    }: Effect.Success<ReturnType<typeof readHistory>>,
  ) =>
    Effect.fromResult(turns).pipe(
      Effect.mapError((cause) =>
        runtimeQueryError("loadSessionHistory", input, "runtime_unavailable", cause.message, cause),
      ),
      Effect.map((saved) => applySavedTurns(history, saved, exposesCompletionState)),
      Effect.flatMap((history) => {
        if (!dependencies.projectHandoffHistory) return Effect.succeed(history);
        return dependencies
          .projectHandoffHistory(input, history)
          .pipe(
            Effect.mapError((cause) =>
              runtimeQueryError(
                "loadSessionHistory",
                input,
                "scope_mismatch",
                "Cannot verify the runtime handoff context. Reload this session's history.",
                cause,
              ),
            ),
          );
      }),
    );

  return {
    loadRuntimeCatalog: (input) =>
      read("loadRuntimeCatalog", input, () => dependencies.reads.loadRuntimeCatalog(input)),
    searchFiles: (input) => read("searchFiles", input, () => dependencies.reads.searchFiles(input)),
    loadVerificationHistory: (input) =>
      read("loadSessionHistory", input, (access) =>
        dependencies.reads
          .loadSessionHistory(input, access)
          .pipe(Effect.map((value) => value.history)),
      ),
    loadSessionMessage: (input, messageId) =>
      read("loadSessionHistory", input, (access) =>
        dependencies.reads
          .loadSessionHistory(input, access, messageId)
          .pipe(Effect.map(({ history }) => history[0] ?? null)),
      ),
    loadSessionHistory: (input) =>
      readHistory(input).pipe(Effect.flatMap((result) => visibleHistory(input, result))),
    loadInheritedHistory: (input, source) =>
      Effect.gen(function* () {
        const result = yield* readHistory(input);
        // Verify the original native message before the transcript projection removes its prefix.
        const match = readInheritedItems(
          result.native.history,
          source.firstMessageId,
          source.prefix,
          source.digest,
        );
        if (!match) return null;
        return { ...match, messages: yield* visibleHistory(input, result) };
      }),
    loadStagedHandoffHistory: (input) =>
      requireWorkspace("loadSessionHistory", input).pipe(
        Effect.andThen(
          dependencies.reads.loadSessionHistory(input, {
            kind: "staged_handoff",
            member: dependencies.isStagedHandoffMember?.(input) === true,
          }),
        ),
        Effect.map(({ history }) => history),
      ),
    loadSessionTodos: (input) =>
      read("loadSessionTodos", input, (access) =>
        dependencies.reads.loadSessionTodos(input, access),
      ),
    loadSessionMcpServers: (input) =>
      read("loadSessionMcpServers", input, () => dependencies.reads.loadSessionMcpServers(input)),
    loadSessionDiff: (input) =>
      read("loadSessionDiff", input, () => dependencies.reads.loadSessionDiff(input)),
    loadFileStatus: (input) =>
      read("loadFileStatus", input, () => dependencies.reads.loadFileStatus(input)),
  };
};
