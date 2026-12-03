import {
  appendWorkflowEditorContext,
  splitWorkflowEditorContext,
  type WorkflowEditorChatContext,
} from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";

type MessagePart = { readonly kind: string };
type TextPart = { readonly kind: "text"; readonly text: string; readonly synthetic?: boolean };

const isTextPart = (part: MessagePart): part is TextPart =>
  part.kind === "text" && !("synthetic" in part && part.synthetic === true);

/**
 * The index of the text part that carries the open workflow context of a Workflow designer
 * message: the last text part that the user wrote. -1 when the message has none.
 */
const contextPartIndex = (parts: readonly MessagePart[]): number => parts.findLastIndex(isTextPart);

/**
 * The parts of a user message without the open workflow context that the workflow editor chat
 * adds after the text. A text part that holds only the context goes. Other parts stay unchanged.
 */
export const stripWorkflowEditorContextFromParts = <Part extends MessagePart>(
  parts: readonly Part[],
): Part[] => {
  const index = contextPartIndex(parts);
  const part = parts[index];
  if (part === undefined || !isTextPart(part)) return [...parts];
  const { text, context } = splitWorkflowEditorContext(part.text);
  if (context === null) return [...parts];
  if (text.length === 0) return parts.filter((_, partIndex) => partIndex !== index);
  // SAFETY: The part is a text part of `Part`, and only its text changes.
  return parts.map((candidate) => (candidate === part ? ({ ...part, text } as Part) : candidate));
};

/**
 * The parts of a message from the workflow editor chat with the open workflow context after the
 * text that the user wrote. A message with a slash command stays unchanged, so the runtime reads
 * the command and its arguments as the user wrote them.
 */
export const appendWorkflowEditorContextToParts = (
  parts: readonly AgentUserMessagePart[],
  context: WorkflowEditorChatContext,
): AgentUserMessagePart[] => {
  if (parts.some((part) => part.kind === "slash_command")) return [...parts];
  const last = parts.at(-1);
  if (last?.kind === "text") {
    return [
      ...parts.slice(0, -1),
      { ...last, text: appendWorkflowEditorContext(last.text, context) },
    ];
  }
  return [...parts, { kind: "text", text: appendWorkflowEditorContext("", context) }];
};

/**
 * The edited parts of a queued message with the open workflow context of the original message, so
 * an edit outside the workflow editor keeps the workflow that the user had open. Parts of a message
 * without a context stay unchanged.
 */
export const restoreWorkflowEditorContext = (
  originalParts: readonly MessagePart[],
  editedParts: readonly AgentUserMessagePart[],
): AgentUserMessagePart[] => {
  const original = originalParts[contextPartIndex(originalParts)];
  const context =
    original !== undefined && isTextPart(original)
      ? splitWorkflowEditorContext(original.text).context
      : null;
  return context === null
    ? [...editedParts]
    : appendWorkflowEditorContextToParts(editedParts, context);
};
