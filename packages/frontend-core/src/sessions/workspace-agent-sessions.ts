import { createAgentSessionsStore, type AgentSessionsStore } from "./agent-sessions-store";
import type { AgentOrchestratorState } from "./agent-orchestrator/use-agent-orchestrator-operations";
import type { WorkspaceRef } from "@openducktor/contracts";

/** Views read one workspace; shared listeners also keep hidden transcripts warm. */
export const createWorkspaceAgentSessions = (): WorkspaceAgentSessions => {
  const controllers = new Map<string, { controller: AgentOrchestratorState; stop: () => void }>();
  const globalListeners = new Set<() => void>();
  const workspaceListeners = new Map<string | null, Set<() => void>>();
  const empty = createAgentSessionsStore();
  const notifySet = (listeners: Set<() => void> | undefined) => {
    if (!listeners || listeners.size === 0) return;
    if (listeners.size === 1) {
      listeners.values().next().value?.();
      return;
    }
    for (const listener of Array.from(listeners)) listener();
  };
  const notifyWorkspace = (workspaceId: string) => {
    notifySet(workspaceListeners.get(workspaceId));
    notifySet(globalListeners);
  };
  const getStore = (workspaceId: string): AgentSessionsStore | null =>
    controllers.get(workspaceId)?.controller.sessionStore ?? null;
  const listSessionTaskIds = (scope: WorkspaceRef) =>
    getStore(scope.workspaceId)?.listSessionTaskIds(scope) ?? [];
  const removeTaskSessions = (scope: WorkspaceRef, taskIds: string[]) =>
    getStore(scope.workspaceId)?.removeTaskSessions(scope, taskIds);
  const subscribe: AgentSessionsStore["subscribe"] = (listener) => {
    globalListeners.add(listener);
    return () => {
      globalListeners.delete(listener);
    };
  };
  const subscribeWorkspace = (workspaceId: string | null): AgentSessionsStore["subscribe"] => {
    return (listener) => {
      let scoped = workspaceListeners.get(workspaceId);
      if (!scoped) {
        scoped = new Set();
        workspaceListeners.set(workspaceId, scoped);
      }
      scoped.add(listener);
      return () => {
        scoped.delete(listener);
        if (scoped.size === 0) {
          workspaceListeners.delete(workspaceId);
        }
      };
    };
  };
  const createView = (workspaceId: string | null): AgentSessionsStore => {
    const selectedStore = () => getStore(workspaceId ?? "") ?? empty;
    const requireStore = () => {
      const store = getStore(workspaceId ?? "");
      if (!store)
        throw new Error(
          `Session state for workspace '${workspaceId}' is unavailable. Reopen the workspace before changing a session.`,
        );
      return store;
    };
    return {
      subscribe: subscribeWorkspace(workspaceId),
      subscribeAll: subscribe,
      getWorkspaceStore: getStore,
      getSessionSource: (identity) => {
        const selected = selectedStore().getSessionSource(identity);
        if (selected) return selected;
        for (const { controller } of controllers.values()) {
          const source = controller.sessionStore.getSessionSource(identity);
          if (source) return source;
        }
        return null;
      },
      getActivitySnapshot: () => selectedStore().getActivitySnapshot(),
      listSessionSnapshots: () => selectedStore().listSessionSnapshots(),
      getSessionSnapshot: (identity) => selectedStore().getSessionSnapshot(identity),
      getSubmissionOutcome: (identity, submissionId) =>
        selectedStore().getSubmissionOutcome(identity, submissionId),
      getHandoffOperation: (identity) => selectedStore().getHandoffOperation(identity),
      getHandoffBaseline: (runnerId) => selectedStore().getHandoffBaseline(runnerId),
      getHandoffHostEpoch: () => selectedStore().getHandoffHostEpoch(),
      getVisiblePendingInputSnapshot: (identity) =>
        selectedStore().getVisiblePendingInputSnapshot(identity),
      commitSessionCollection: (commit) => requireStore().commitSessionCollection(commit),
      setSessionCollection: (updater) => requireStore().setSessionCollection(updater),
      replaceSession: (session) => requireStore().replaceSession(session),
      removeSession: (identity) => requireStore().removeSession(identity),
      updateSession: (identity, updater) => requireStore().updateSession(identity, updater),
      applyLiveSessionEnvelope: (envelope) => requireStore().applyLiveSessionEnvelope(envelope),
      recordHistoryEnvelope: (envelope) => requireStore().recordHistoryEnvelope(envelope),
      listSessionTaskIds,
      removeTaskSessions,
    };
  };
  return {
    subscribe,
    createView,
    getController: (workspaceId: string | null) =>
      controllers.get(workspaceId ?? "")?.controller ?? null,
    publish: (workspaceId: string, controller: AgentOrchestratorState) => {
      const current = controllers.get(workspaceId);
      if (current?.controller === controller) return;
      current?.stop();
      controllers.set(workspaceId, {
        controller,
        stop: controller.sessionStore.subscribe(() => notifyWorkspace(workspaceId)),
      });
      notifyWorkspace(workspaceId);
    },
    release: (workspaceId: string) => {
      controllers.get(workspaceId)?.stop();
      controllers.delete(workspaceId);
      notifyWorkspace(workspaceId);
    },
  };
};

export type WorkspaceAgentSessions = {
  subscribe: AgentSessionsStore["subscribe"];
  createView: (workspaceId: string | null) => AgentSessionsStore;
  getController: (workspaceId: string | null) => AgentOrchestratorState | null;
  publish: (workspaceId: string, controller: AgentOrchestratorState) => void;
  release: (workspaceId: string) => void;
};
