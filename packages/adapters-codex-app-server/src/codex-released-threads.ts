import { compareRuntimeVersion } from "@openducktor/core";
import type { CodexLocalSessionState } from "./codex-local-session-state";
import type { CodexAppServerClient, CodexThreadUnloadFailureHandler } from "./types";

/**
 * From this version, Codex unloads a thread without a subscriber only after the thread was idle for
 * a while. An earlier version stops the thread at once, also during a turn.
 */
const CODEX_IDLE_THREAD_UNLOAD_MINIMUM_VERSION = "0.121.0";

type CodexReleasedThreadsDeps = {
  sessions: Pick<CodexLocalSessionState, "has" | "openExclusively">;
  clientForRuntime: (
    runtimeId: string,
  ) => Pick<CodexAppServerClient, "threadResume" | "threadUnsubscribe">;
  readLoadedThreadIds: (runtimeId: string) => Promise<ReadonlySet<string>>;
  readRuntimeVersion: () => string | null;
  onFailure: CodexThreadUnloadFailureHandler | undefined;
};

/**
 * Ends the Codex subscription to the threads of released sessions. Codex keeps a thread with a
 * subscriber loaded, and with it the MCP processes of the thread.
 */
export class CodexReleasedThreads {
  /** The subagent threads that share the subscription of a root thread, by root thread ID. */
  private readonly subagentsByRoot = new Map<string, Set<string>>();
  /** The root threads whose subagents lost their subscription. */
  private readonly unsubscribedRoots = new Set<string>();
  private generation = Symbol();

  constructor(private readonly deps: CodexReleasedThreadsDeps) {}

  /**
   * Ends the subscription to a released thread and its subagents. A subagent of a session that is
   * still open keeps its subscription until the release of that session, `openOwnerThreadId`, which
   * still shows its events. The release does not wait for Codex.
   */
  release(input: {
    runtimeId: string;
    threadId: string;
    subagentThreadIds: readonly string[];
    openOwnerThreadId: string | undefined;
  }): void {
    const { runtimeId, threadId, subagentThreadIds, openOwnerThreadId } = input;
    const version = compareRuntimeVersion(
      this.deps.readRuntimeVersion(),
      CODEX_IDLE_THREAD_UNLOAD_MINIMUM_VERSION,
    );
    if (!version?.supported) return;
    this.addSubagents(threadId, subagentThreadIds);
    if (openOwnerThreadId !== undefined) {
      const subagents = this.subagentsByRoot.get(threadId) ?? [];
      this.addSubagents(openOwnerThreadId, [threadId, ...subagents]);
      return;
    }
    // The lock keeps the order of this request and a reopen of the thread.
    void this.report(runtimeId, `stop following the released thread '${threadId}'`, () =>
      this.deps.sessions.openExclusively(threadId, () => this.unsubscribe(runtimeId, threadId)),
    );
  }

  /**
   * Follows the loaded subagents of a reopened thread again. Codex does not subscribe to them with
   * their parent, so the events of a subagent that gets a new message would be lost. The caller
   * holds the open lock of the thread.
   */
  async reopened(runtimeId: string, threadId: string): Promise<void> {
    if (!this.unsubscribedRoots.delete(threadId)) return;
    const subagents = this.subagentsByRoot.get(threadId) ?? [];
    await this.report(runtimeId, `follow the subagents of the thread '${threadId}'`, async () => {
      const loaded = await this.deps.readLoadedThreadIds(runtimeId);
      const client = this.deps.clientForRuntime(runtimeId);
      await settleAll(
        [...subagents].filter((id) => loaded.has(id) && !this.deps.sessions.has(id)),
        (id) => client.threadResume({ threadId: id, excludeTurns: true }),
      );
    });
  }

  clear(): void {
    this.subagentsByRoot.clear();
    this.unsubscribedRoots.clear();
    this.generation = Symbol();
  }

  private async unsubscribe(runtimeId: string, threadId: string): Promise<void> {
    // An open that was already running can finish after the release.
    if (this.deps.sessions.has(threadId)) return;
    const subagents = this.subagentsByRoot.get(threadId);
    if (subagents) this.unsubscribedRoots.add(threadId);
    const client = this.deps.clientForRuntime(runtimeId);
    const unsubscribeClosed = async (id: string) => {
      if (!this.deps.sessions.has(id)) await client.threadUnsubscribe({ threadId: id });
    };
    // The caller holds the lock of the root. A subagent can open as its own session meanwhile.
    await settleAll([...(subagents ?? []), threadId], (id) =>
      id === threadId
        ? unsubscribeClosed(id)
        : this.deps.sessions.openExclusively(id, () => unsubscribeClosed(id)),
    );
  }

  private addSubagents(rootThreadId: string, threadIds: readonly string[]): void {
    if (threadIds.length === 0) return;
    const subagents = this.subagentsByRoot.get(rootThreadId) ?? new Set();
    for (const threadId of threadIds) subagents.add(threadId);
    this.subagentsByRoot.set(rootThreadId, subagents);
  }

  /** Reports a failure instead of failing the release or the reopen. A runtime stop is no failure. */
  private async report(
    runtimeId: string,
    action: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const { generation } = this;
    try {
      await work();
    } catch (cause) {
      if (this.generation !== generation) return;
      const detail = cause instanceof Error ? cause.message : String(cause);
      this.deps.onFailure?.({
        runtimeId,
        error: new Error(
          `Codex could not ${action}. Restart the Codex runtime if its processes stay open or subagent updates are missing. Cause: ${detail}`,
          { cause },
        ),
      });
    }
  }
}

/** Runs every request, then fails with the first failure. */
const settleAll = async <Result>(
  threadIds: readonly string[],
  request: (threadId: string) => Promise<Result>,
): Promise<void> => {
  const results = await Promise.allSettled(threadIds.map(request));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
};
