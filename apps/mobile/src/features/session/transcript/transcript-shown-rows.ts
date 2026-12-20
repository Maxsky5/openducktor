import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";

/**
 * Merges earlier history pages prepended to `rows` into a frozen `heldRows` snapshot without
 * unfreezing newly streamed rows appended at the bottom. Handles both pinned leading rows (such
 * as a system prompt staying at index 0) and a merged top boundary row (such as a tool run
 * extending into an earlier page). Returns `heldRows` unchanged by reference when no new earlier
 * rows precede the anchor.
 */
export const mergePrependedHeldRows = (
  heldRows: readonly AgentChatTranscriptRow[],
  rows: readonly AgentChatTranscriptRow[],
): readonly AgentChatTranscriptRow[] => {
  if (heldRows.length === 0 || rows.length === 0) return heldRows;

  const firstHeld = heldRows[0];
  if (firstHeld && rows[0]?.key !== firstHeld.key) {
    const anchorIndex = rows.findIndex((row) => row.key === firstHeld.key);
    if (anchorIndex > 0) {
      return [...rows.slice(0, anchorIndex), ...heldRows];
    }
  }

  // Fallback when row 0 is pinned at index 0 (for example a system prompt) or merged with a
  // prepended boundary row: anchor on the earliest subsequent held row that moved forward.
  const probeLimit = Math.min(heldRows.length, 4);
  if (probeLimit <= 1) return heldRows;

  const indexByKey = new Map<string, number>();
  for (let index = 0; index < rows.length; index += 1) {
    const key = rows[index]?.key;
    if (key !== undefined && !indexByKey.has(key)) {
      indexByKey.set(key, index);
    }
  }
  for (let heldIndex = 1; heldIndex < probeLimit; heldIndex += 1) {
    const candidate = heldRows[heldIndex];
    if (!candidate) continue;
    const nextIndex = indexByKey.get(candidate.key);
    if (nextIndex !== undefined && nextIndex > heldIndex) {
      return [...rows.slice(0, nextIndex), ...heldRows.slice(heldIndex)];
    }
  }

  return heldRows;
};
