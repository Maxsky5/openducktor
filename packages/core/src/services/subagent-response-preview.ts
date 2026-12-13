export const SUBAGENT_RESPONSE_PREVIEW_LENGTH = 240;

/** Keep a single line of the reply in the parent transcript. */
export function subagentResponsePreview(text: string | null | undefined): string | undefined {
  const preview = text?.trim();
  if (!preview) return undefined;
  const limit = SUBAGENT_RESPONSE_PREVIEW_LENGTH;
  if (preview.length <= limit) return preview.replace(/\s+/gu, " ");
  // Count code points in a bounded prefix so truncation cannot split a surrogate pair.
  const chars = Array.from(preview.slice(0, limit * 2));
  if (chars.length > limit) chars.splice(limit - 1, chars.length, "…");
  return chars.join("").replace(/\s+/gu, " ");
}
