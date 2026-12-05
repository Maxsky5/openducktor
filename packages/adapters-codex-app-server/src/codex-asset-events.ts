import type {
  CodexRuntimeNotification,
  CodexRuntimeStreamEvent,
} from "./codex-runtime-event-schema";
import { threadIdFromRuntimeStreamEvent } from "./codex-runtime-events";

export type CodexMcpNotification = Extract<
  CodexRuntimeNotification,
  { method: "mcpServer/startupStatus/updated" | "mcpServer/oauthLogin/completed" }
>;

export type CodexMcpNotificationListener = {
  onNotification(notification: CodexMcpNotification): void;
  onRuntimeStopped(): void;
};

const threadKey = (runtimeId: string, threadId: string) => `${runtimeId}\u0000${threadId}`;

export class CodexAssetEvents {
  private readonly listeners = new Map<string, Set<CodexMcpNotificationListener>>();
  private readonly threads = new Set<string>();

  subscribe(runtimeId: string, listener: CodexMcpNotificationListener): () => void {
    let set = this.listeners.get(runtimeId);
    if (!set) {
      set = new Set();
      this.listeners.set(runtimeId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(runtimeId) === set) this.listeners.delete(runtimeId);
    };
  }

  addThread(runtimeId: string, threadId: string): void {
    this.threads.add(threadKey(runtimeId, threadId));
  }

  removeThread(runtimeId: string, threadId: string): void {
    this.threads.delete(threadKey(runtimeId, threadId));
  }

  observe(event: CodexRuntimeStreamEvent): boolean {
    if (event.kind !== "notification") return false;
    const notification = event.message;
    if (
      notification.method === "mcpServer/startupStatus/updated" ||
      notification.method === "mcpServer/oauthLogin/completed"
    ) {
      for (const listener of this.listeners.get(event.runtimeId) ?? []) {
        listener.onNotification(notification);
      }
      return true;
    }
    if (this.threads.size === 0) return false;
    const threadId = threadIdFromRuntimeStreamEvent(event);
    return threadId !== null && this.threads.has(threadKey(event.runtimeId, threadId));
  }

  clearRuntime(runtimeId: string): void {
    const listeners = this.listeners.get(runtimeId);
    this.listeners.delete(runtimeId);
    for (const key of this.threads) {
      if (key.startsWith(`${runtimeId}\u0000`)) this.threads.delete(key);
    }
    for (const listener of listeners ?? []) listener.onRuntimeStopped();
  }
}
