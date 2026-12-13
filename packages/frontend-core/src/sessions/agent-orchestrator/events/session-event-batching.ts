import { RUNNING_TOOL_UPDATE_INTERVAL_MS } from "@openducktor/contracts";
import type { SessionEvent } from "./session-event-types";

const IMMEDIATE_SESSION_EVENT_TYPE_LIST = [
  "session_policy_notice",
  "user_message",
  "approval_required",
  "approval_resolved",
  "mcp_reconnect_started",
  "question_required",
  "question_resolved",
  "session_compaction_started",
  "session_compacted",
  "transcript_retracted",
  "session_context_updated",
  "session_context_error",
  "runtime_slash_commands_changed",
  "turn_error",
  "session_error",
  "session_idle",
  "session_turn_finished",
  "image_generation_turn_started",
  "image_generation_settled",
  "session_finished",
] as const satisfies readonly SessionEvent["type"][];

type ImmediateSessionEvent = Extract<
  SessionEvent,
  { type: (typeof IMMEDIATE_SESSION_EVENT_TYPE_LIST)[number] }
>;

export type QueuedSessionEvent = Exclude<SessionEvent, ImmediateSessionEvent>;

type QueuedSessionEventEntry<
  Item extends QueuedSessionEventBatchItem = QueuedSessionEventBatchItem,
> = {
  key: string;
  item: Item;
};

const IMMEDIATE_SESSION_EVENT_TYPES = new Set<SessionEvent["type"]>(
  IMMEDIATE_SESSION_EVENT_TYPE_LIST,
);

// Streamed text renders block by block, so an update costs a few milliseconds and a short interval
// keeps the stream smooth. A tool update changes a whole card, so it waits longer.
export const TEXT_STREAM_INTERVAL_MS = 100;

const minAssistantPartEmitIntervalMs = (
  event: Extract<QueuedSessionEvent, { type: "assistant_part" }>,
): number | null => {
  if (event.part.kind === "text" || event.part.kind === "reasoning") {
    return event.part.completed ? null : TEXT_STREAM_INTERVAL_MS;
  }
  if (event.part.kind === "tool") {
    return event.part.status === "completed" || event.part.status === "error"
      ? null
      : RUNNING_TOOL_UPDATE_INTERVAL_MS;
  }
  return null;
};

const assertUnhandledQueuedSessionEvent = (event: never): never => {
  throw new Error(`Unhandled queued session event '${JSON.stringify(event)}'.`);
};

const queuedSessionEventKey = (event: QueuedSessionEvent, eventIndex: number): string => {
  switch (event.type) {
    case "session_started":
      return "session_started";
    case "assistant_delta":
      return `assistant_delta:${event.channel}:${event.messageId}`;
    case "assistant_part":
      return `assistant_part:${event.part.kind}:${event.part.messageId}:${event.part.partId}`;
    case "assistant_message":
      return `assistant_message:${event.messageId}`;
    case "session_status":
      return `session_status:${eventIndex}`;
    case "session_todos_updated":
      return "session_todos_updated";
    default:
      return assertUnhandledQueuedSessionEvent(event);
  }
};

const queuedSessionEventMinEmitIntervalMs = (event: QueuedSessionEvent): number | null => {
  switch (event.type) {
    case "assistant_delta":
    case "assistant_message":
      return TEXT_STREAM_INTERVAL_MS;
    case "assistant_part":
      return minAssistantPartEmitIntervalMs(event);
    case "session_started":
    case "session_status":
    case "session_todos_updated":
      return null;
    default:
      return assertUnhandledQueuedSessionEvent(event);
  }
};

const mergeQueuedSessionEvent = <Event extends QueuedSessionEvent>(
  previous: Event,
  event: Event,
): Event => {
  if (previous.type === "assistant_delta" && event.type === "assistant_delta") {
    return {
      ...event,
      delta: `${previous.delta}${event.delta}`,
    };
  }

  if (previous.type === "assistant_message" && event.type === "assistant_message") {
    const updates: Pick<
      Extract<SessionEvent, { type: "assistant_message" }>,
      "forkPoint" | "generationTokensPerSecond"
    > = {};
    if (!event.forkPoint && previous.forkPoint) updates.forkPoint = previous.forkPoint;
    if (
      event.generationTokensPerSecond === undefined &&
      previous.generationTokensPerSecond !== undefined
    )
      updates.generationTokensPerSecond = previous.generationTokensPerSecond;
    return { ...event, ...updates };
  }

  if (
    previous.type === "assistant_part" &&
    event.type === "assistant_part" &&
    (event.part.kind === "text" || event.part.kind === "reasoning")
  ) {
    // Keep the first timestamp so completion cannot move a tool ahead of this part.
    return { ...event, timestamp: previous.timestamp };
  }

  if (
    previous.type === "assistant_part" &&
    previous.part.kind === "subagent" &&
    event.type === "assistant_part" &&
    event.part.kind === "subagent"
  ) {
    return {
      ...event,
      part: {
        ...previous.part,
        ...event.part,
      },
    };
  }

  return event;
};

const replacesDelta = (
  snapshot: QueuedSessionEventBatchItem,
  update: QueuedSessionEventBatchItem,
): boolean => {
  const { event } = snapshot;
  const delta = update.event;
  if (
    delta.type !== "assistant_delta" ||
    snapshot.routeKey !== update.routeKey ||
    event.externalSessionId !== delta.externalSessionId
  )
    return false;

  // History keeps part IDs and order, so a final message replaces only deltas.
  if (event.type === "assistant_message") return event.messageId === delta.messageId;

  // An unfinished replay also replaces the text already streamed for this message.
  return (
    event.type === "assistant_part" &&
    event.part.kind === "text" &&
    delta.channel === "text" &&
    event.part.messageId === delta.messageId &&
    !event.part.synthetic &&
    event.part.text.trim().length > 0
  );
};

export const isImmediateSessionEvent = (event: SessionEvent): event is ImmediateSessionEvent => {
  return IMMEDIATE_SESSION_EVENT_TYPES.has(event.type);
};

export const shouldFlushQueuedSessionEventImmediately = (event: QueuedSessionEvent): boolean =>
  event.type === "assistant_part" &&
  event.part.kind === "text" &&
  minAssistantPartEmitIntervalMs(event) === null;

const mergeQueuedSessionEvents = <Item extends QueuedSessionEventBatchItem>(
  events: Item[],
): QueuedSessionEventEntry<Item>[] => {
  const entries: QueuedSessionEventEntry<Item>[] = [];

  for (const [eventIndex, item] of events.entries()) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const candidate = entries[index]?.item;
      if (candidate && replacesDelta(item, candidate)) {
        entries.splice(index, 1);
      }
    }

    const key = `${item.routeKey}:${queuedSessionEventKey(item.event, eventIndex)}`;
    const existingIndex = entries.findIndex((entry) => entry.key === key);
    if (existingIndex === -1) {
      entries.push({ key, item });
      continue;
    }

    const previous = entries[existingIndex]?.item;
    if (!previous) {
      entries[existingIndex] = { key, item };
      continue;
    }

    entries[existingIndex] = {
      key,
      item: {
        ...item,
        firstTimestamp: previous.firstTimestamp ?? previous.event.timestamp,
        event: mergeQueuedSessionEvent(previous.event, item.event),
      },
    };
  }

  return entries;
};

export const prepareForcedQueuedSessionEvents = <Item extends QueuedSessionEventBatchItem>(
  events: Item[],
): Item[] => mergeQueuedSessionEvents(events).map((entry) => entry.item);

export type QueuedSessionEventBatchItem<Event extends QueuedSessionEvent = QueuedSessionEvent> = {
  event: Event;
  routeKey: string;
  /** Place a merged row by its first event, while the latest event keeps tool timing. */
  firstTimestamp?: string;
};

type PreparedQueuedSessionEvents<
  Item extends QueuedSessionEventBatchItem = QueuedSessionEventBatchItem,
> = {
  readyEvents: Item[];
  deferredEvents: Item[];
  nextDelayMs: number | null;
};

export type SessionEventBatcher = {
  prepareQueuedSessionEvents: <Item extends QueuedSessionEventBatchItem>(
    events: Item[],
  ) => PreparedQueuedSessionEvents<Item>;
};

type CreateSessionEventBatcherOptions = {
  nowMs?: () => number;
};

export const createSessionEventBatcher = (
  options: CreateSessionEventBatcherOptions = {},
): SessionEventBatcher => {
  const lastEmittedAtByKey = new Map<string, number>();
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    prepareQueuedSessionEvents: (events) => {
      const mergedEntries = mergeQueuedSessionEvents(events);
      const readyEvents: typeof events = [];
      const deferredEvents: typeof events = [];
      let nextDelayMs: number | null = null;
      const emittedAtMs = nowMs();

      for (const entry of mergedEntries) {
        // A delta cannot overtake the snapshot it extends.
        if (
          entry.item.event.type === "assistant_delta" &&
          deferredEvents.some((earlier) => replacesDelta(earlier, entry.item))
        ) {
          deferredEvents.push(entry.item);
          continue;
        }
        const minEmitIntervalMs = queuedSessionEventMinEmitIntervalMs(entry.item.event);
        if (!minEmitIntervalMs) {
          lastEmittedAtByKey.set(entry.key, emittedAtMs);
          readyEvents.push(entry.item);
          continue;
        }

        const lastEmittedAt = lastEmittedAtByKey.get(entry.key);
        if (lastEmittedAt === undefined) {
          lastEmittedAtByKey.set(entry.key, emittedAtMs);
          readyEvents.push(entry.item);
          continue;
        }

        const elapsedMs = emittedAtMs - lastEmittedAt;
        if (elapsedMs >= minEmitIntervalMs) {
          lastEmittedAtByKey.set(entry.key, emittedAtMs);
          readyEvents.push(entry.item);
          continue;
        }

        deferredEvents.push(entry.item);
        const remainingMs = minEmitIntervalMs - elapsedMs;
        nextDelayMs = nextDelayMs === null ? remainingMs : Math.min(nextDelayMs, remainingMs);
      }

      return {
        readyEvents,
        deferredEvents,
        nextDelayMs,
      };
    },
  };
};
