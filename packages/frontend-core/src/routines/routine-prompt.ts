import { GOAL_SLASH_COMMAND } from "@openducktor/contracts";
import {
  type AgentMessageTextToken,
  type AgentUserMessagePart,
  agentMessagePartsFromText,
  detectAgentFileReferenceKind,
  findAgentMessageTextTokens,
  serializeAgentUserMessagePartsToText,
} from "@openducktor/core";
import type { AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import {
  segmentsToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "../drafts/agent-chat-composer-message-parts";

/** A path that ends with a file extension. Other text after an `@` can be a name or a package. */
const FILE_PATH = /\.[^\s./]*[^\s./,;:!?)}\]]$/u;
/** The host ends an unquoted path at a space, and drops punctuation from its end. */
const isPlainPath = (path: string): boolean => FILE_PATH.test(path) && !/[\s"]/u.test(path);

const savedPath = (part: AgentUserMessagePart): AgentUserMessagePart => {
  if (part.kind !== "file_reference") return part;
  const { file } = part;
  const path = file.kind === "directory" ? `${file.path.replace(/\/+$/u, "")}/` : file.path;
  return isPlainPath(path)
    ? part
    : { ...part, file: { ...file, path: `"${path.replaceAll(/["\\]/gu, "\\$&")}"` } };
};

/**
 * The prompt text that a Routine saves. The host resolves its `/command`, `$skill`, and `@path`
 * references again at each start.
 */
export const routinePromptText = ({ segments }: AgentChatComposerDraft): string =>
  serializeAgentUserMessagePartsToText(segmentsToUserMessageParts(segments).map(savedPath));

/**
 * The reference that a token shows as, or null for text that only looks like one, such as `$HOME`
 * or `@types/node`. The host decides at each start, with the files and the skills of that time.
 */
const referenceOf = (token: AgentMessageTextToken, prompt: string): AgentUserMessagePart | null => {
  switch (token.kind) {
    case "slash_command": {
      const { trigger } = token;
      return {
        kind: "slash_command",
        command:
          trigger.toLowerCase() === GOAL_SLASH_COMMAND.trigger
            ? { ...GOAL_SLASH_COMMAND, hints: [...GOAL_SLASH_COMMAND.hints] }
            : { id: trigger, trigger, title: trigger, hints: [] },
      };
    }
    case "skill_mention": {
      const { name } = token;
      return /[a-z]/u.test(name)
        ? { kind: "skill_mention", skill: { id: name, name, path: name } }
        : null;
    }
    case "file_reference": {
      const isQuoted = prompt[token.start + 1] === '"';
      if (!isQuoted && !isPlainPath(token.path)) return null;
      const path = token.path.replace(/\/+$/u, "") || token.path;
      const kind = detectAgentFileReferenceKind({
        filePath: path,
        isDirectory: token.path.endsWith("/"),
      });
      const name = path.split("/").at(-1) ?? path;
      return { kind: "file_reference", file: { id: path, path, name, kind } };
    }
  }
};

/** The editor draft of a saved prompt, with its references as chips. */
export const routinePromptDraft = (prompt: string): AgentChatComposerDraft =>
  userMessagePartsToComposerDraft(
    agentMessagePartsFromText(prompt, findAgentMessageTextTokens(prompt), (token) =>
      referenceOf(token, prompt),
    ),
  );
