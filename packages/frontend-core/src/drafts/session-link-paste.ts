import { formatSessionId, mayHoldSessionLink } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { errorMessage } from "../lib/errors";
import { resolveSessionEntry } from "../queries/session-directory";
import type { SessionMentionScope } from "../sessions/composer/session-mentions";
import { findSessionLinks } from "../sessions/messages/session-links";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEditResult,
  type AgentChatComposerFocusTarget,
  type AgentChatComposerSegment,
  createSessionMentionSegment,
  createTextSegment,
  normalizeComposerDraft,
} from "./agent-chat-composer-draft";

/**
 * Turns the session links of pasted text into session chips. A link becomes a chip when its
 * session exists in the current workspace and is not the current session. Other links, such as a
 * link to another workspace, stay text. Returns null when the text has no session link to convert,
 * so the caller pastes the text as it is.
 */
export const resolvePastedSessionLinks = async ({
  queryClient,
  workspaceId,
  currentSessionId,
  text,
}: {
  queryClient: QueryClient;
  workspaceId: string;
  /** The OpenDucktor session ID of the session that the composer sends to. */
  currentSessionId: string | null;
  text: string;
}): Promise<AgentChatComposerSegment[] | null> => {
  const links = findSessionLinks(text).filter(
    (link) =>
      link.address.workspaceId === workspaceId &&
      formatSessionId(link.address) !== currentSessionId,
  );
  if (links.length === 0) return null;
  const entries = await Promise.all(
    links.map((link) => resolveSessionEntry(queryClient, link.address)),
  );
  const segments: AgentChatComposerSegment[] = [];
  let cursor = 0;
  links.forEach((link, index) => {
    const entry = entries[index];
    if (!entry || entry.sessionId === currentSessionId) return;
    if (link.start > cursor) segments.push(createTextSegment(text.slice(cursor, link.start)));
    segments.push(createSessionMentionSegment(entry.address, entry.displayName));
    cursor = link.end;
  });
  if (segments.length === 0) return null;
  if (cursor < text.length) segments.push(createTextSegment(text.slice(cursor)));
  return segments;
};

/** Text that a paste put in one text segment, from `start`. */
type PastedTextRange = { segmentId: string; start: number; text: string };

/**
 * The range of text that an edit put in a text segment, ending at the caret after the edit. The
 * range grows to each whole session link that it touches, so a paste that replaces part of a link
 * converts the whole link. Null when the text segment at the caret does not hold the text there.
 */
const pastedTextRangeEndingAt = (
  draft: AgentChatComposerDraft,
  caret: AgentChatComposerFocusTarget,
  text: string,
): PastedTextRange | null => {
  const segment = draft.segments.find(({ id }) => id === caret.segmentId);
  let start = caret.offset - text.length;
  let end = caret.offset;
  if (segment?.kind !== "text" || start < 0 || segment.text.slice(start, end) !== text) return null;
  for (const link of findSessionLinks(segment.text)) {
    if (link.start >= end || link.end <= start) continue;
    start = Math.min(start, link.start);
    end = Math.max(end, link.end);
  }
  return { segmentId: segment.id, start, text: segment.text.slice(start, end) };
};

const holdsPastedText = (draft: AgentChatComposerDraft, range: PastedTextRange): boolean => {
  const segment = draft.segments.find(({ id }) => id === range.segmentId);
  return (
    segment?.kind === "text" &&
    range.start >= 0 &&
    segment.text.slice(range.start, range.start + range.text.length) === range.text
  );
};

/**
 * Replaces pasted text with the segments of its session links. Returns null when the draft no
 * longer holds the pasted text in its place, for example after a send or an edit of the text, so
 * the text stays as it is. `caret` is the caret of the user now: when it is still at the end of
 * the paste, the caret goes after the new segments; else it keeps its place in the text.
 */
const replacePastedText = (
  draft: AgentChatComposerDraft,
  range: PastedTextRange,
  segments: readonly AgentChatComposerSegment[],
  caret: AgentChatComposerFocusTarget | null,
): AgentChatComposerDraftEditResult | null => {
  if (!holdsPastedText(draft, range)) return null;
  const end = range.start + range.text.length;
  const withoutPaste: AgentChatComposerDraft = {
    ...draft,
    segments: draft.segments.map((segment) =>
      segment.kind === "text" && segment.id === range.segmentId
        ? { ...segment, text: `${segment.text.slice(0, range.start)}${segment.text.slice(end)}` }
        : segment,
    ),
  };
  const result = insertSegmentsInDraft(withoutPaste, segments, {
    segmentId: range.segmentId,
    offset: range.start,
  });
  if (!result || !caret || (caret.segmentId === range.segmentId && caret.offset === end)) {
    return result;
  }
  // A caret after the paste in the same text moves with that text. Other carets keep their place.
  const focusTarget =
    caret.segmentId === range.segmentId && caret.offset > end && result.focusTarget
      ? {
          segmentId: result.focusTarget.segmentId,
          offset: result.focusTarget.offset + caret.offset - end,
        }
      : caret;
  return { ...result, focusTarget };
};

/** The title of the notice of a failed session link check, the same on every client. */
export const SESSION_LINK_CHECK_FAILED_TITLE = "Session links stay as text";

/** The description of the notice of a failed session link check. */
export const sessionLinkCheckFailedDescription = (cause: unknown): string =>
  `OpenDucktor could not check them. ${errorMessage(cause)}`;

/**
 * Turns the session links that a paste or an edit put in a draft into the chips that the host
 * confirms. `caretAtPaste` is the caret right after the edit, in `draftAtPaste`. The text stays as
 * it is until the check ends; then only the edited range changes, and only while the draft that
 * `readCurrent` gives still holds it in its place. Null means nothing to change: no session link,
 * no eligible session, or a draft that moved on. A failed directory read rejects.
 */
export const convertPastedSessionLinks = async ({
  text,
  draftAtPaste,
  caretAtPaste,
  resolve,
  readCurrent,
}: {
  text: string;
  draftAtPaste: AgentChatComposerDraft;
  caretAtPaste: AgentChatComposerFocusTarget;
  resolve: (text: string) => Promise<AgentChatComposerSegment[] | null>;
  /** The draft and the caret of the user when the check ends. */
  readCurrent: () => {
    draft: AgentChatComposerDraft;
    caret: AgentChatComposerFocusTarget | null;
  };
}): Promise<AgentChatComposerDraftEditResult | null> => {
  const range = pastedTextRangeEndingAt(draftAtPaste, caretAtPaste, text);
  if (range === null || !mayHoldSessionLink(range.text)) return null;
  const segments = await resolve(range.text);
  if (segments === null) return null;
  const current = readCurrent();
  return replacePastedText(current.draft, range, segments, current.caret);
};

/**
 * The draft that a send carries: the session links that are still text turn into session chips,
 * as a paste turns them, and each chip takes the current title of its session. A chip of a
 * session that is not available keeps the title it has. So a link whose paste check has not ended
 * still reaches the agent as a session pointer. A failed directory read rejects.
 */
export const resolveDraftSessionReferences = async <Draft extends AgentChatComposerDraft>({
  queryClient,
  scope,
  draft,
}: {
  queryClient: QueryClient;
  scope: Pick<SessionMentionScope, "workspaceId" | "currentSessionId">;
  draft: Draft;
}): Promise<Draft> => {
  const linked = await Promise.all(
    draft.segments.map(async (segment): Promise<AgentChatComposerSegment[]> => {
      if (segment.kind !== "text" || !mayHoldSessionLink(segment.text)) return [segment];
      const resolved = await resolvePastedSessionLinks({
        queryClient,
        ...scope,
        text: segment.text,
      });
      return resolved ?? [segment];
    }),
  );
  const segments = await Promise.all(
    linked.flat().map(async (segment): Promise<AgentChatComposerSegment> => {
      if (segment.kind !== "session_mention") return segment;
      const entry = await resolveSessionEntry(queryClient, segment.session);
      return entry === null || entry.displayName === segment.label
        ? segment
        : { ...segment, label: entry.displayName };
    }),
  );
  return normalizeComposerDraft({ ...draft, segments });
};

/**
 * Inserts pasted segments at the caret of a text segment. The caret
 * moves after the pasted content.
 */
const insertSegmentsInDraft = (
  draft: AgentChatComposerDraft,
  segments: readonly AgentChatComposerSegment[],
  target: AgentChatComposerFocusTarget,
): AgentChatComposerDraftEditResult | null => {
  const normalized = normalizeComposerDraft(draft);
  const index = normalized.segments.findIndex(
    (segment) => segment.kind === "text" && segment.id === target.segmentId,
  );
  const targetSegment = normalized.segments[index];
  if (targetSegment?.kind !== "text") return null;
  const offset = Math.min(target.offset, targetSegment.text.length);
  const before = createTextSegment(targetSegment.text.slice(0, offset), targetSegment.id);
  const afterText = targetSegment.text.slice(offset);
  const last = segments.at(-1);
  // The caret goes to the end of the pasted text, before the text that followed the caret.
  const after =
    last?.kind === "text"
      ? createTextSegment(`${last.text}${afterText}`, last.id)
      : createTextSegment(afterText);
  const caretOffset = last?.kind === "text" ? last.text.length : 0;
  const inserted = last?.kind === "text" ? segments.slice(0, -1) : segments;
  const next = normalized.segments.slice();
  next.splice(index, 1, before, ...inserted, after);
  const draftResult = normalizeComposerDraft({ ...normalized, segments: next });
  // Normalization merges text that no chip separates into the text segment before it.
  const lastChip = inserted.findLastIndex((segment) => segment.kind !== "text");
  if (lastChip >= 0) {
    return { draft: draftResult, focusTarget: { segmentId: after.id, offset: caretOffset } };
  }
  const insertedLength = inserted.reduce(
    (length, segment) => length + (segment.kind === "text" ? segment.text.length : 0),
    0,
  );
  return {
    draft: draftResult,
    focusTarget: {
      segmentId: before.id,
      offset: before.text.length + insertedLength + caretOffset,
    },
  };
};
