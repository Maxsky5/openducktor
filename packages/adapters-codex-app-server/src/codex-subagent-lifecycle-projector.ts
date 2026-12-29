import { type AgentEvent, setBoundedMapEntry } from "@openducktor/core";
import { MAX_CODEX_BUFFERED_THREAD_COUNT } from "./codex-app-server-shared";
import type { CodexSessionLookup } from "./codex-local-session-state";
import {
  type CodexSubagentLifecycleUpdate,
  codexSubagentLifecycleUpdateFromNotification,
} from "./codex-subagent-lifecycle";
import {
  type CodexSubagentLinkInput,
  type CodexSubagentLinkState,
  type CodexSubagentRoute,
  isTerminalSubagentStatus,
  SUBAGENT_STATUS_PRECEDENCE,
} from "./codex-subagent-link-state";
import type { CodexNotificationRecord } from "./types";

type CodexSubagentLifecycleProjectorDeps = {
  sessions: CodexSessionLookup;
  subagents: CodexSubagentLinkState;
  emitParentSessionEvent: (externalSessionId: string, event: AgentEvent) => void;
};

const isNewerLifecycleUpdate = (
  existing: CodexSubagentLifecycleUpdate,
  incoming: CodexSubagentLifecycleUpdate,
): boolean => {
  if (incoming.timestampMs !== existing.timestampMs) {
    return incoming.timestampMs > existing.timestampMs;
  }
  if (incoming.allowStatusRestart !== existing.allowStatusRestart) {
    return incoming.allowStatusRestart;
  }
  return SUBAGENT_STATUS_PRECEDENCE[incoming.status] >= SUBAGENT_STATUS_PRECEDENCE[existing.status];
};

export class CodexSubagentLifecycleProjector {
  private readonly pendingLifecycleByRuntimeId = new Map<
    string,
    Map<string, CodexSubagentLifecycleUpdate>
  >();

  constructor(private readonly deps: CodexSubagentLifecycleProjectorDeps) {}

  projectBufferedRoute(route: CodexSubagentRoute): void {
    if (!this.deps.sessions.get(route.parentExternalSessionId)) {
      return;
    }
    const { runtimeId } = route;
    const update = this.pendingLifecycleByRuntimeId
      .get(runtimeId)
      ?.get(route.childExternalSessionId);
    if (!update) {
      return;
    }
    if (this.projectLifecycleUpdate(runtimeId, route.childExternalSessionId, update, route)) {
      this.deletePendingLifecycle(runtimeId, route.childExternalSessionId);
    }
  }

  projectNotification(runtimeId: string, notification: CodexNotificationRecord): void {
    if (notification.method !== "turn/started" && notification.method !== "turn/completed") {
      return;
    }
    const { threadId: childThreadId } = notification.params;
    const route = this.deps.subagents.routeForChild(childThreadId, runtimeId);
    const update = codexSubagentLifecycleUpdateFromNotification(notification);
    if (!update) {
      return;
    }
    if (!route) {
      this.rememberPendingLifecycle(runtimeId, childThreadId, update);
      return;
    }
    if (!this.projectLifecycleUpdate(runtimeId, childThreadId, update, route)) {
      this.rememberPendingLifecycle(runtimeId, childThreadId, update);
    }
  }

  clearSession(threadId: string, runtimeId?: string): void {
    if (runtimeId) {
      this.deletePendingLifecycle(runtimeId, threadId);
      return;
    }
    for (const pendingRuntimeId of this.pendingLifecycleByRuntimeId.keys()) {
      this.deletePendingLifecycle(pendingRuntimeId, threadId);
    }
  }

  clearRuntime(runtimeId: string): void {
    this.pendingLifecycleByRuntimeId.delete(runtimeId);
  }

  private projectLifecycleUpdate(
    runtimeId: string,
    childThreadId: string,
    update: CodexSubagentLifecycleUpdate,
    route: CodexSubagentRoute,
  ): boolean {
    const parentSession = this.deps.sessions.get(route.parentExternalSessionId);
    if (parentSession && parentSession.runtimeId !== runtimeId) {
      throw new Error(
        `Cannot project Codex subagent lifecycle for thread '${childThreadId}' because parent '${parentSession.threadId}' belongs to runtime '${parentSession.runtimeId}', not '${runtimeId}'.`,
      );
    }
    const previousStatus = this.deps.subagents.statusForChild(childThreadId, runtimeId);
    const linkInput: CodexSubagentLinkInput = {
      runtimeId,
      parentThreadId: route.parentExternalSessionId,
      childThreadId,
      itemId: childThreadId,
      status: update.status,
      allowStatusRestart: update.allowStatusRestart,
    };
    if (update.error) {
      linkInput.error = update.error;
    }
    if (update.status === "running") {
      linkInput.startedAtMs = update.timestampMs;
    } else {
      linkInput.endedAtMs = update.timestampMs;
    }
    const part = this.deps.subagents.upsertLink(linkInput);
    if (!parentSession) {
      return false;
    }
    const isSameTerminalLifecycle =
      isTerminalSubagentStatus(part.status) && part.status === update.status;
    if (part.status === previousStatus && !isSameTerminalLifecycle) {
      return true;
    }
    this.deps.emitParentSessionEvent(parentSession.threadId, {
      type: "assistant_part",
      externalSessionId: parentSession.threadId,
      timestamp: new Date(update.timestampMs).toISOString(),
      part,
    });
    return true;
  }

  private rememberPendingLifecycle(
    runtimeId: string,
    childThreadId: string,
    update: CodexSubagentLifecycleUpdate,
  ): void {
    const lifecycleByThreadId = this.pendingLifecycleByRuntimeId.get(runtimeId) ?? new Map();
    const existing = lifecycleByThreadId.get(childThreadId);
    if (!existing || isNewerLifecycleUpdate(existing, update)) {
      setBoundedMapEntry(
        lifecycleByThreadId,
        childThreadId,
        update,
        MAX_CODEX_BUFFERED_THREAD_COUNT,
      );
    }
    setBoundedMapEntry(
      this.pendingLifecycleByRuntimeId,
      runtimeId,
      lifecycleByThreadId,
      MAX_CODEX_BUFFERED_THREAD_COUNT,
    );
  }

  private deletePendingLifecycle(runtimeId: string, childThreadId: string): void {
    const lifecycleByThreadId = this.pendingLifecycleByRuntimeId.get(runtimeId);
    lifecycleByThreadId?.delete(childThreadId);
    if (lifecycleByThreadId?.size === 0) {
      this.pendingLifecycleByRuntimeId.delete(runtimeId);
    }
  }
}
