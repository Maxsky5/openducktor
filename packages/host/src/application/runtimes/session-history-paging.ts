import type { AgentSessionHistoryPage, AgentToolPart } from "@openducktor/contracts";
import {
  isSystemPromptHistoryMessage,
  projectSessionHistoryBackgroundQuestions,
  type AgentSessionHistoryMessage,
} from "@openducktor/core";
import { compactHistoryMessage } from "./session-history-compaction";

const DEFAULT_HISTORY_PAGE_LIMIT = 500;
const MAX_HISTORY_PAGE_LIMIT = 2000;
const DEFAULT_HISTORY_PAGE_MAX_BYTES = 1_536 * 1024;
const MAX_HISTORY_PAGE_BYTES = 4 * 1024 * 1024;
/** Ceiling for one compacted message so an extreme message cannot trip `REMOTE_MAX_REPLY_BYTES`. */
const MAX_SINGLE_PAGED_MESSAGE_BYTES = 4 * 1024 * 1024;
const OVERSIZED_TEXT_NOTICE = "\n\n[Truncated: content exceeded the remote page size limit.]";
/** Keep at least this share of collected messages when snapping forward to a clean turn boundary. */
const MIN_TURN_SNAP_RETAINED_RATIO = 0.25;
const OCCURRENCE_CURSOR_PREFIX = "odt-cursor:v1:";

export type SliceSessionHistoryPageResult =
  | { readonly kind: "page"; readonly page: AgentSessionHistoryPage }
  | { readonly kind: "cursor_not_found" };

const measureJsonBytes = (
  value: AgentSessionHistoryMessage | AgentSessionHistoryMessage["parts"][number],
): number => Buffer.byteLength(JSON.stringify(value), "utf8");

const clipText = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}${OVERSIZED_TEXT_NOTICE}` : text;

const stripOversizedToolPart = (part: AgentToolPart): AgentToolPart => {
  const minimal: AgentToolPart = {
    kind: "tool",
    messageId: part.messageId,
    partId: part.partId,
    callId: part.callId,
    tool: part.tool,
    toolType: part.toolType,
    status: part.status,
    detailsOmitted: { input: true, output: true },
  };
  if (part.title) minimal.title = part.title.slice(0, 128);
  if (part.error) minimal.error = part.error.slice(0, 260);
  if (part.startedAtMs !== undefined) minimal.startedAtMs = part.startedAtMs;
  if (part.endedAtMs !== undefined) minimal.endedAtMs = part.endedAtMs;
  return minimal;
};

/** Bounds one oversized compacted message within `MAX_SINGLE_PAGED_MESSAGE_BYTES`. */
const boundSingleOversizedMessage = (
  message: AgentSessionHistoryMessage,
  measuredBytes: number,
): AgentSessionHistoryMessage => {
  if (measuredBytes <= MAX_SINGLE_PAGED_MESSAGE_BYTES) return message;
  if (message.role === "system") {
    return { ...message, text: clipText(message.text, 64 * 1024) };
  }
  if (message.role === "user") {
    return {
      ...message,
      text: clipText(message.text, 64 * 1024),
      displayParts: [],
      parts: message.parts.map((part) =>
        part.kind === "tool" ? stripOversizedToolPart(part) : part,
      ),
    };
  }
  const perPartLimit = Math.min(
    64 * 1024,
    Math.max(2048, Math.floor(2_000_000 / Math.max(1, message.parts.length))),
  );
  const boundedParts = message.parts.map((part) => {
    if (part.kind === "tool") return stripOversizedToolPart(part);
    if (part.kind === "text" || part.kind === "reasoning") {
      return { ...part, text: clipText(part.text, perPartLimit) };
    }
    if (part.kind === "subagent") {
      const next = { ...part };
      if (next.prompt !== undefined) next.prompt = clipText(next.prompt, perPartLimit);
      if (next.responsePreview !== undefined) {
        next.responsePreview = clipText(next.responsePreview, perPartLimit);
      }
      if (next.error !== undefined) next.error = clipText(next.error, perPartLimit);
      return next;
    }
    return part;
  });
  const base: Extract<AgentSessionHistoryMessage, { role: "assistant" }> = {
    ...message,
    text: clipText(message.text, 64 * 1024),
    parts: boundedParts,
  };
  if (measureJsonBytes(base) <= MAX_SINGLE_PAGED_MESSAGE_BYTES) return base;
  let used = measureJsonBytes({ ...base, parts: [] });
  const keptParts: typeof base.parts = [];
  for (const part of base.parts) {
    const partBytes = measureJsonBytes(part) + 1;
    if (used + partBytes > MAX_SINGLE_PAGED_MESSAGE_BYTES) break;
    keptParts.push(part);
    used += partBytes;
  }
  return { ...base, parts: keptParts };
};

const isTurnBoundaryMessage = (message: AgentSessionHistoryMessage): boolean =>
  message.role === "user" &&
  !message.messageId.endsWith(":question-resolution") &&
  (message.text.trim().length > 0 || (message.displayParts?.length ?? 0) > 0);

const buildFirstIndexByMessageId = (
  messages: readonly AgentSessionHistoryMessage[],
): ReadonlyMap<string, number> => {
  const firstIndexById = new Map<string, number>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message && !firstIndexById.has(message.messageId)) {
      firstIndexById.set(message.messageId, index);
    }
  }
  return firstIndexById;
};

const encodeHistoryPageCursor = (
  filtered: readonly AgentSessionHistoryMessage[],
  firstIndexById: ReadonlyMap<string, number>,
  startIndex: number,
): string | undefined => {
  const message = filtered[startIndex];
  if (!message) return undefined;
  if (firstIndexById.get(message.messageId) === startIndex) {
    return message.messageId;
  }
  let occurrence = 0;
  for (let index = 0; index < startIndex; index += 1) {
    if (filtered[index]?.messageId === message.messageId) {
      occurrence += 1;
    }
  }
  return `${OCCURRENCE_CURSOR_PREFIX}${occurrence}:${message.messageId}`;
};

const resolveCursorIndex = (
  filtered: readonly AgentSessionHistoryMessage[],
  firstIndexById: ReadonlyMap<string, number>,
  cursor: string,
): number => {
  const directIndex = firstIndexById.get(cursor);
  if (directIndex !== undefined) return directIndex;
  if (!cursor.startsWith(OCCURRENCE_CURSOR_PREFIX)) return -1;
  const payload = cursor.slice(OCCURRENCE_CURSOR_PREFIX.length);
  const separator = payload.indexOf(":");
  if (separator <= 0) return -1;
  const occurrenceText = payload.slice(0, separator);
  if (!/^[1-9]\d*$/.test(occurrenceText)) return -1;
  const targetOccurrence = Number(occurrenceText);
  const messageId = payload.slice(separator + 1);
  if (messageId.length === 0) return -1;
  let seen = 0;
  for (let index = 0; index < filtered.length; index += 1) {
    if (filtered[index]?.messageId !== messageId) continue;
    if (seen === targetOccurrence) return index;
    seen += 1;
  }
  return -1;
};

/**
 * Slices a tail-first, byte-budgeted, turn-boundary-aware compact page of session history.
 * Always includes at least one message when messages exist before the cursor.
 * Returns `{ kind: "cursor_not_found" }` if `beforeMessageId` does not exist in history.
 */
export const sliceSessionHistoryPageResult = (
  history: readonly AgentSessionHistoryMessage[],
  options: {
    beforeMessageId?: string | undefined;
    limit?: number | undefined;
    maxBytes?: number | undefined;
    includeSystemPrompt?: boolean | undefined;
  } = {},
): SliceSessionHistoryPageResult => {
  const includeSystemPrompt = options.includeSystemPrompt !== false;
  const filtered = includeSystemPrompt
    ? history
    : history.filter((message) => !isSystemPromptHistoryMessage(message));
  const firstIndexById = buildFirstIndexByMessageId(filtered);

  let endIndex = filtered.length;
  if (options.beforeMessageId !== undefined) {
    const cursorIndex = resolveCursorIndex(filtered, firstIndexById, options.beforeMessageId);
    if (cursorIndex < 0) {
      return { kind: "cursor_not_found" };
    }
    if (cursorIndex === 0) {
      return {
        kind: "page",
        page: {
          messages: [],
          hasEarlier: false,
          totalMessages: filtered.length,
        },
      };
    }
    endIndex = cursorIndex;
  }

  const maxMessages = Math.min(options.limit ?? DEFAULT_HISTORY_PAGE_LIMIT, MAX_HISTORY_PAGE_LIMIT);
  const budgetBytes = Math.min(
    options.maxBytes ?? DEFAULT_HISTORY_PAGE_MAX_BYTES,
    MAX_HISTORY_PAGE_BYTES,
  );

  const reversed: AgentSessionHistoryMessage[] = [];
  let usedBytes = 0;

  for (let index = endIndex - 1; index >= 0; index -= 1) {
    const raw = filtered[index];
    if (!raw) continue;
    let compacted = compactHistoryMessage(raw);
    const bytes = measureJsonBytes(compacted);
    if (
      reversed.length > 0 &&
      (reversed.length >= maxMessages || usedBytes + bytes > budgetBytes)
    ) {
      break;
    }
    if (reversed.length === 0 && bytes > MAX_SINGLE_PAGED_MESSAGE_BYTES) {
      compacted = boundSingleOversizedMessage(compacted, bytes);
    }
    reversed.push(compacted);
    usedBytes += bytes;
    if (reversed.length >= maxMessages) {
      break;
    }
  }

  let messages = reversed.toReversed();
  let startIndex = endIndex - messages.length;

  // Prefer snapping page starts forward to a clean user-turn boundary so turns and tool runs are
  // not split across pages when a boundary exists inside the page.
  if (startIndex > 0 && messages.length > 1) {
    const firstRaw = filtered[startIndex];
    if (firstRaw && !isTurnBoundaryMessage(firstRaw)) {
      const minRetained = Math.max(1, Math.ceil(messages.length * MIN_TURN_SNAP_RETAINED_RATIO));
      const maxTrimOffset = messages.length - minRetained;
      for (let offset = 1; offset <= maxTrimOffset; offset += 1) {
        const candidateIndex = startIndex + offset;
        const candidate = filtered[candidateIndex];
        if (candidate && isTurnBoundaryMessage(candidate)) {
          messages = messages.slice(offset);
          startIndex = candidateIndex;
          break;
        }
      }
    }
  }

  const hasEarlier = startIndex > 0;
  const nextCursor = hasEarlier
    ? encodeHistoryPageCursor(filtered, firstIndexById, startIndex)
    : undefined;

  const page: AgentSessionHistoryPage = {
    messages,
    hasEarlier,
    totalMessages: filtered.length,
  };
  if (nextCursor !== undefined) {
    page.nextBeforeMessageId = nextCursor;
  }
  if (options.beforeMessageId === undefined) {
    const pendingQuestions = projectSessionHistoryBackgroundQuestions(history);
    if (pendingQuestions.length > 0) {
      page.pendingQuestions = pendingQuestions;
    }
  }
  return { kind: "page", page };
};
