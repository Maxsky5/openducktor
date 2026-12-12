import { RUNNING_TOOL_UPDATE_INTERVAL_MS } from "@openducktor/contracts";
import type { CodexTimedThreadItem } from "./codex-event-mapper";
import type { CodexNotificationRecord } from "./types";

/**
 * The shortest time between two updates of one running item. A client shows a
 * running tool update at most this often, so a shorter time only sends updates that it replaces.
 */
export const LIVE_ITEM_UPDATE_INTERVAL_MS = RUNNING_TOOL_UPDATE_INTERVAL_MS;
/**
 * The running output keeps its last characters, about 200 lines: more than a reader sees at once.
 * Each update sends all of them, so a longer tail sends more bytes each time. The completed
 * command gives all of its output.
 */
export const LIVE_COMMAND_OUTPUT_TAIL_LENGTH = 24 * 1024;
export const LIVE_COMMAND_OUTPUT_CUT_NOTICE = "[Earlier output is shown when the command ends.]\n";

/** The clock that the buffer uses, so a test can run it by hand. `schedule` returns a cancel. */
export type LiveItemTimers = {
  now: () => number;
  schedule: (run: () => void, delayMs: number) => () => void;
};

/**
 * Runs a delayed update of a runtime after the runtime events that came before it. The adapter
 * sends the events of each runtime event to the host in one update, so an update that a timer
 * starts goes through the same queue to reach the host.
 */
export type QueueLiveItemUpdate = (runtimeId: string, update: () => void) => void;

// Codex counts Unicode code points. A supplementary character uses two UTF-16 units.
const trimCommandOutput = (command: CommandOutput): void => {
  const { output } = command;
  if (output.length <= LIVE_COMMAND_OUTPUT_TAIL_LENGTH) return;
  let start = output.length;
  for (let count = 0; start > 0 && count < LIVE_COMMAND_OUTPUT_TAIL_LENGTH; count++) {
    start--;
    if (start > 0 && (output.codePointAt(start - 1) ?? 0) > 0xffff) start--;
  }
  if (start > 0) {
    command.output = output.slice(start);
    command.cut = true;
  }
};

const shownOutput = (command: CommandOutput): string => {
  trimCommandOutput(command);
  return command.cut ? LIVE_COMMAND_OUTPUT_CUT_NOTICE + command.output : command.output;
};

const REAL_TIMERS: LiveItemTimers = {
  now: () => Date.now(),
  schedule: (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
};

type Session = { runtimeId: string; threadId: string };
type Turn = Session & { turnId: string };
type ShowRunning = (item: CodexTimedThreadItem, turnId: string) => void;

type CommandItem = Extract<CodexTimedThreadItem, { type: "commandExecution" }>;
type CommandOutput = {
  item: CommandItem;
  type: "commandExecution";
  output: string;
  cut: boolean;
  emit: (output: string) => void;
};
type TextItem = Extract<CodexTimedThreadItem, { type: "reasoning" | "plan" }>;
type RunningItem = Turn & {
  content: CommandOutput | TextItem;
  lastEmittedAt: number;
  pending: { show: () => void; cancel: () => void } | null;
};

const itemKey = (turn: Turn, itemId: string): string =>
  JSON.stringify([turn.runtimeId, turn.threadId, turn.turnId, itemId]);

/** Keep deltas in native order. Publish the first update immediately and combine later
 * changes until the interval ends. The final item replaces any pending update. */
export class CodexLiveItemUpdates {
  private readonly running = new Map<string, RunningItem>();

  constructor(
    private readonly queueUpdate: QueueLiveItemUpdate,
    private readonly timers: LiveItemTimers = REAL_TIMERS,
  ) {}

  follow(
    { runtimeId, threadId }: Session,
    notification: CodexNotificationRecord,
    showRunning: ShowRunning,
  ): void {
    switch (notification.method) {
      case "item/started": {
        const { item, startedAtMs, turnId } = notification.params;
        const turn = { runtimeId, threadId, turnId };
        this.flushText(turn, item.id);
        if (item.type === "commandExecution") {
          this.start(turn, { ...item, startedAtMs }, (output) =>
            showRunning({ ...item, startedAtMs, aggregatedOutput: output }, turnId),
          );
        } else if (item.type === "plan") {
          this.track(turn, item.id, { ...item, startedAtMs });
        } else if (item.type === "reasoning") {
          this.track(turn, item.id, {
            ...item,
            startedAtMs,
            summary: [...item.summary],
            content: [...item.content],
          });
        }
        return;
      }
      case "item/plan/delta": {
        const { turnId, itemId, delta } = notification.params;
        const key = itemKey({ runtimeId, threadId, turnId }, itemId);
        const entry = this.running.get(key);
        if (!delta || entry?.content.type !== "plan") return;
        entry.content.text += delta;
        const item = entry.content;
        this.publish(entry, () => showRunning(item, turnId));
        return;
      }
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta": {
        const { turnId, itemId, delta } = notification.params;
        const summary = notification.method === "item/reasoning/summaryTextDelta";
        const index = summary ? notification.params.summaryIndex : notification.params.contentIndex;
        // Codex live_thread_projection::append_indexed_text bounds each section list.
        if (!delta || index < 0 || index >= 1024) return;
        const turn = { runtimeId, threadId, turnId };
        const key = itemKey(turn, itemId);
        const entry =
          this.running.get(key) ??
          this.track(turn, itemId, { type: "reasoning", id: itemId, summary: [], content: [] });
        if (entry.content.type !== "reasoning") return;
        const sections = summary ? entry.content.summary : entry.content.content;
        while (sections.length <= index) sections.push("");
        sections[index] += delta;
        const item = entry.content;
        this.publish(entry, () => showRunning(item, turnId));
        return;
      }
      case "turn/completed":
        this.flushText({ runtimeId, threadId, turnId: notification.params.turn.id });
        return;
      case "item/completed":
        this.finish(
          { runtimeId, threadId, turnId: notification.params.turnId },
          notification.params.item.id,
        );
    }
  }

  private track(
    { runtimeId, threadId, turnId }: Turn,
    itemId: string,
    content: RunningItem["content"],
  ): RunningItem {
    const key = itemKey({ runtimeId, threadId, turnId }, itemId);
    this.forget(key);
    const entry = {
      runtimeId,
      threadId,
      turnId,
      content,
      lastEmittedAt: Number.NEGATIVE_INFINITY,
      pending: null,
    };
    this.running.set(key, entry);
    return entry;
  }

  start(turn: Turn, item: CommandItem, emit: CommandOutput["emit"]): void {
    this.track(turn, item.id, {
      type: "commandExecution",
      item,
      output: item.aggregatedOutput ?? "",
      cut: false,
      emit,
    });
  }

  snapshot(turn: Turn): CodexTimedThreadItem[] {
    const items: CodexTimedThreadItem[] = [];
    for (const entry of this.running.values()) {
      if (
        entry.runtimeId !== turn.runtimeId ||
        entry.threadId !== turn.threadId ||
        entry.turnId !== turn.turnId
      )
        continue;
      const item = entry.content;
      if (item.type === "commandExecution") {
        items.push({ ...item.item, aggregatedOutput: shownOutput(item) });
      } else if (item.type === "reasoning") {
        items.push({ ...item, summary: [...item.summary], content: [...item.content] });
      } else {
        items.push({ ...item });
      }
    }
    return items;
  }

  append(turn: Turn, itemId: string, delta: string): void {
    const key = itemKey(turn, itemId);
    const entry = this.running.get(key);
    if (!delta || entry?.content.type !== "commandExecution") return;
    const command = entry.content;
    command.output += delta;
    if (command.output.length > 4 * LIVE_COMMAND_OUTPUT_TAIL_LENGTH) trimCommandOutput(command);
    if (entry.pending) return;
    this.publish(entry, () => command.emit(shownOutput(command)));
  }

  private publish(entry: RunningItem, show: () => void): void {
    if (entry.pending) {
      entry.pending.show = show;
      return;
    }
    const wait = entry.lastEmittedAt + LIVE_ITEM_UPDATE_INTERVAL_MS - this.timers.now();
    if (wait <= 0) {
      entry.lastEmittedAt = this.timers.now();
      show();
      return;
    }
    const pending = {
      show,
      cancel: this.timers.schedule(() => {
        this.queueUpdate(entry.runtimeId, () => {
          if (entry.pending === pending) this.flush(entry);
        });
      }, wait),
    };
    entry.pending = pending;
  }

  // A new item can cause a history read before the next timer fires.
  private flushText(turn: Turn, replacedId?: string): void {
    for (const entry of this.running.values()) {
      if (
        entry.pending &&
        entry.runtimeId === turn.runtimeId &&
        entry.threadId === turn.threadId &&
        entry.turnId === turn.turnId &&
        entry.content.type !== "commandExecution" &&
        entry.content.id !== replacedId
      )
        this.flush(entry);
    }
  }

  private flush(entry: RunningItem): void {
    const pending = entry.pending;
    if (!pending) return;
    pending.cancel();
    entry.pending = null;
    entry.lastEmittedAt = this.timers.now();
    pending.show();
  }

  finish(turn: Turn, itemId: string): void {
    this.forget(itemKey(turn, itemId));
  }

  finishAll(runtimeId: string, threadId?: string, turnId?: string): void {
    for (const [key, item] of this.running) {
      if (
        item.runtimeId === runtimeId &&
        (threadId === undefined || item.threadId === threadId) &&
        (turnId === undefined || item.turnId === turnId)
      )
        this.forget(key);
    }
  }

  private forget(key: string): void {
    const entry = this.running.get(key);
    if (!entry) return;
    entry.pending?.cancel();
    entry.pending = null;
    this.running.delete(key);
  }
}
