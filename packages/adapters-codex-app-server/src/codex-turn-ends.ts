/** Codex answers `turn/interrupt` just before it sends `turn/completed` for the same turn. */
export const CODEX_TURN_END_CONFIRMATION_LIMIT_MS = 10_000;

type TurnEndWait = {
  readonly runtimeId: string;
  readonly threadId: string;
  readonly turnId: string;
  /** Ends the wait. A failed wait gives its reason. */
  readonly settle: (failure?: string) => void;
};

const threadKey = (runtimeId: string, threadId: string): string => `${runtimeId}\u0000${threadId}`;

/** The confirmed turn ends of the retained sessions, from live `turn/completed` notifications. */
export class CodexTurnEnds {
  /** The latest ended turn of each thread, by runtime and thread. */
  private readonly endedTurnIds = new Map<string, string>();
  private readonly waits = new Set<TurnEndWait>();

  observe(runtimeId: string, threadId: string, turnId: string): void {
    this.endedTurnIds.set(threadKey(runtimeId, threadId), turnId);
    for (const wait of this.waits)
      if (wait.runtimeId === runtimeId && wait.threadId === threadId && wait.turnId === turnId)
        wait.settle();
  }

  /**
   * Resolves at the end of the turn, or at once when it ended. Rejects after
   * `CODEX_TURN_END_CONFIRMATION_LIMIT_MS`, or when the adapter stops following the thread.
   */
  async confirmed(runtimeId: string, threadId: string, turnId: string): Promise<void> {
    if (this.endedTurnIds.get(threadKey(runtimeId, threadId)) === turnId) return;
    await new Promise<void>((resolve, reject) => {
      const wait: TurnEndWait = {
        runtimeId,
        threadId,
        turnId,
        settle: (failure) => {
          clearTimeout(limit);
          this.waits.delete(wait);
          if (failure === undefined) resolve();
          else reject(new Error(failure));
        },
      };
      this.waits.add(wait);
      const limit = setTimeout(
        () =>
          wait.settle(
            `Codex did not confirm within ${CODEX_TURN_END_CONFIRMATION_LIMIT_MS / 1000} seconds that the turn of session '${threadId}' ended. The turn may still run. Retry Stop or restart the runtime.`,
          ),
        CODEX_TURN_END_CONFIRMATION_LIMIT_MS,
      );
    });
  }

  /** Stops following the thread, or each thread of the runtime when `threadId` is not set. */
  clear(runtimeId: string, threadId?: string): void {
    const prefix = threadKey(runtimeId, threadId ?? "");
    for (const key of this.endedTurnIds.keys())
      if (threadId === undefined ? key.startsWith(prefix) : key === prefix)
        this.endedTurnIds.delete(key);
    for (const wait of this.waits)
      if (wait.runtimeId === runtimeId && (threadId ?? wait.threadId) === wait.threadId)
        wait.settle(
          `OpenDucktor stopped following the Codex session '${wait.threadId}' before Codex confirmed that its turn ended.`,
        );
  }
}
