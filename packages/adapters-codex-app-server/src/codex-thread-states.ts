/** One state for each thread of each runtime. */
export class CodexThreadStates<State> {
  private readonly threadsByRuntimeId = new Map<string, Map<string, State>>();

  get(runtimeId: string, threadId: string): State | undefined {
    return this.threadsByRuntimeId.get(runtimeId)?.get(threadId);
  }

  set(runtimeId: string, threadId: string, state: State): void {
    let threads = this.threadsByRuntimeId.get(runtimeId);
    if (!threads) {
      threads = new Map();
      this.threadsByRuntimeId.set(runtimeId, threads);
    }
    threads.set(threadId, state);
  }

  /** The state of the thread. A thread without a state gets the result of `create`. */
  ensure(runtimeId: string, threadId: string, create: () => State): State {
    const existing = this.get(runtimeId, threadId);
    if (existing !== undefined) return existing;
    const created = create();
    this.set(runtimeId, threadId, created);
    return created;
  }

  /** Forgets a thread. Without a runtime, it forgets the thread in every runtime. */
  delete(runtimeId: string | undefined, threadId: string): void {
    for (const [entryRuntimeId, threads] of this.threadsByRuntimeId) {
      if (runtimeId !== undefined && entryRuntimeId !== runtimeId) continue;
      threads.delete(threadId);
      if (threads.size === 0) this.threadsByRuntimeId.delete(entryRuntimeId);
    }
  }

  clearRuntime(runtimeId: string): void {
    this.threadsByRuntimeId.delete(runtimeId);
  }
}
