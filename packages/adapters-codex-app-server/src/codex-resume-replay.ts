import type { CodexSessionLookup } from "./codex-local-session-state";
import {
  type CodexRuntimeStreamEvent,
  threadIdFromRuntimeStreamEvent,
} from "./codex-runtime-events";

type Enqueue = (event: CodexRuntimeStreamEvent) => void;

type PendingReplay = {
  events: Array<{ event: CodexRuntimeStreamEvent; enqueue: Enqueue }>;
  responseIndex?: number;
};

const coveredByResume = (
  event: CodexRuntimeStreamEvent,
  turnId: string,
  unfinished: ReadonlySet<string>,
): boolean => {
  if (event.kind !== "notification") return false;
  const { message } = event;
  switch (message.method) {
    case "item/started":
      return message.params.turnId === turnId && unfinished.has(message.params.item.id);
    case "item/agentMessage/delta":
    case "item/plan/delta":
    case "item/commandExecution/outputDelta":
    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta":
    case "item/fileChange/patchUpdated":
      return message.params.turnId === turnId && unfinished.has(message.params.itemId);
    default:
      return false;
  }
};

export class CodexResumeReplay {
  private readonly byThread = new Map<string, PendingReplay>();
  private readonly openLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly sessions: CodexSessionLookup,
    private readonly waitForEvents: (runtimeId: string) => Promise<void>,
  ) {}

  route(enqueue: Enqueue): Enqueue {
    return (event) => {
      if (this.byThread.size > 0) {
        const threadId = threadIdFromRuntimeStreamEvent(event);
        const pending = threadId && this.byThread.get(threadId);
        if (pending) {
          pending.events.push({ event, enqueue });
          return;
        }
      }
      enqueue(event);
    };
  }

  /**
   * Waits until no other open of the thread runs, and returns the release of this open. An open
   * reads the open sessions only after the lock, so it reuses the session that an earlier open
   * opened instead of a second `thread/resume`.
   */
  async lockOpen(threadId: string): Promise<() => void> {
    const previous = this.openLocks.get(threadId);
    const { promise, resolve } = Promise.withResolvers<void>();
    this.openLocks.set(threadId, promise);
    await previous;
    return () => {
      if (this.openLocks.get(threadId) === promise) this.openLocks.delete(threadId);
      resolve();
    };
  }

  async openExclusively<T>(threadId: string, open: () => Promise<T>): Promise<T> {
    const unlock = await this.lockOpen(threadId);
    try {
      return await open();
    } finally {
      unlock();
    }
  }

  // The resume response and replay can arrive in one read. An import registers its
  // owner only after the workspace accepts the source. Callers hold the open lock of the thread.
  hold(threadId: string) {
    if (this.byThread.has(threadId))
      throw new Error(
        `Codex thread '${threadId}' was resumed twice at once without its open lock.`,
      );
    const pending: PendingReplay = { events: [] };
    this.byThread.set(threadId, pending);
    const release = () => {
      if (this.byThread.get(threadId) !== pending) return;
      this.byThread.delete(threadId);
      const session = this.sessions.get(threadId);
      if (!session) return;
      for (const { event, enqueue } of pending.events) enqueue(event);
      return session.runtimeId;
    };
    return {
      release,
      // Callers can steer the turn as soon as the session opens.
      finish: async () => {
        const runtimeId = release();
        if (runtimeId) await this.waitForEvents(runtimeId);
      },
      markResponse: () => {
        pending.responseIndex = pending.events.length;
      },
    };
  }

  async withHold<T>(
    threadId: string,
    resume: (markResponse: () => void) => Promise<T>,
  ): Promise<T> {
    const { release, finish, markResponse } = this.hold(threadId);
    try {
      const result = await resume(markResponse);
      await finish();
      return result;
    } catch (error) {
      release();
      throw error;
    }
  }

  // Queue earlier turn transitions and requests before the snapshot. Release handles later events.
  flushBeforeSnapshot(
    threadId: string,
    turnId: string,
    unfinished: readonly { id: string }[],
  ): void {
    const pending = this.byThread.get(threadId);
    if (!pending) return;
    const boundary = pending.responseIndex ?? pending.events.length;
    if (boundary === 0) return;
    const ids = new Set(unfinished.map((item) => item.id));
    for (const { event, enqueue } of pending.events.splice(0, boundary)) {
      if (!coveredByResume(event, turnId, ids)) enqueue(event);
    }
  }
}
