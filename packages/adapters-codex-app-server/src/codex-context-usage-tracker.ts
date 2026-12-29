import { extractCodexTokenUsageTotals } from "./codex-app-server-transcript";
import { CodexThreadStates } from "./codex-thread-states";
import type { CodexNotificationRecord, CodexSessionContextUsage } from "./types";

export class CodexContextUsageTracker {
  private readonly latestByThread = new CodexThreadStates<CodexSessionContextUsage>();

  initializeFreshThread(runtimeId: string, threadId: string): void {
    this.latestByThread.ensure(runtimeId, threadId, () => ({ totalTokens: 0 }));
  }

  latest(runtimeId: string, threadId: string): CodexSessionContextUsage | null {
    return this.latestByThread.get(runtimeId, threadId) ?? null;
  }

  observeNotification(runtimeId: string, notification: CodexNotificationRecord): void {
    if (notification.method !== "thread/tokenUsage/updated") {
      return;
    }
    const { threadId } = notification.params;
    const usage = extractCodexTokenUsageTotals(notification.params);
    if (!usage) {
      throw new Error(
        `Codex context usage notification for thread '${threadId}' has invalid token usage.`,
      );
    }
    this.latestByThread.set(runtimeId, threadId, usage);
  }

  clearRuntime(runtimeId: string): void {
    this.latestByThread.clearRuntime(runtimeId);
  }

  clearSession(threadId: string, runtimeId?: string): void {
    this.latestByThread.delete(runtimeId, threadId);
  }
}
