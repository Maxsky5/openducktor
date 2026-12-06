import type { AgentUserMessageSourceText } from "@openducktor/core";

type MessagePart = { readonly kind: string };
type TextPart = { readonly kind: "text"; readonly text: string; readonly synthetic?: boolean };

const isUserTextPart = (part: MessagePart): part is TextPart =>
  part.kind === "text" && !("synthetic" in part && part.synthetic === true);

const readSourceText = (part: MessagePart): AgentUserMessageSourceText | undefined =>
  // SAFETY: Only reference parts have `sourceText`, and it is always a source text range.
  "sourceText" in part ? (part.sourceText as AgentUserMessageSourceText | undefined) : undefined;

/**
 * The parts of a user message without the text from `start` to `end`. The offsets count the text
 * of the text parts that the user wrote, in order. A synthetic text part stays. A reference whose
 * source text lies in the range goes, and a later reference moves back.
 */
export const withoutTextRange = <Part extends MessagePart>(
  parts: readonly Part[],
  start: number,
  end: number,
): Part[] => {
  let offset = 0;
  const removed = end - start;
  return parts.flatMap((part): Part[] => {
    if (isUserTextPart(part)) {
      const partStart = offset;
      offset += part.text.length;
      const text =
        part.text.slice(0, Math.max(0, start - partStart)) +
        part.text.slice(Math.max(0, end - partStart));
      // SAFETY: The part is a text part of `Part`, and only its text changes.
      return text.length > 0 ? [{ ...part, text } as Part] : [];
    }
    const sourceText = readSourceText(part);
    if (!sourceText || sourceText.end <= start) return [part];
    if (sourceText.start < end) return [];
    const moved = { start: sourceText.start - removed, end: sourceText.end - removed };
    return [{ ...part, sourceText: { ...sourceText, ...moved } }];
  });
};
