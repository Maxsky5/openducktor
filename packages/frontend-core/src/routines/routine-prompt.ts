import { type AgentUserMessagePart, serializeAgentUserMessagePartsToText } from "@openducktor/core";
import type { AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import {
  segmentsToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "../drafts/agent-chat-composer-message-parts";

/** The host ends an unquoted path at a space, and drops punctuation from its end. */
const NEEDS_QUOTES = /[\s"]|[,.;:!?)}\]]$/u;

const withQuotedPath = (part: AgentUserMessagePart): AgentUserMessagePart =>
  part.kind === "file_reference" && NEEDS_QUOTES.test(part.file.path)
    ? {
        ...part,
        file: { ...part.file, path: `"${part.file.path.replaceAll(/["\\]/gu, "\\$&")}"` },
      }
    : part;

/**
 * The prompt text that a Routine saves. The host resolves its `/command`, `$skill`, and `@path`
 * references again at each start.
 */
export const routinePromptText = ({ segments }: AgentChatComposerDraft): string =>
  serializeAgentUserMessagePartsToText(segmentsToUserMessageParts(segments).map(withQuotedPath));

/** The editor draft of a saved prompt. Its references show as the text that the host resolves. */
export const routinePromptDraft = (prompt: string): AgentChatComposerDraft =>
  userMessagePartsToComposerDraft([{ kind: "text", text: prompt }]);
