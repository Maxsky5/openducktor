import { createAgentSessionsStore, type AgentSessionsStore } from "./agent-sessions-store";
import type { AgentOrchestratorState } from "./agent-orchestrator/use-agent-orchestrator-operations";
import type { WorkspaceRef } from "@openducktor/contracts";

/** Views read one workspace; shared listeners also keep hidden transcripts warm. */
export const createWorkspaceAgentSessions = (): WorkspaceAgentSessions => {
  const controllers = new Map<string, { controller: AgentOrchestratorState; stop: () => void }>();
  const listeners = new Set<() => void>();
  const empty = createAgentSessionsStore();
  const notify = () => {
    for (const listener of Array.from(listeners)) listener();
  };
  const getStore = (workspaceId: string): AgentSessionsStore | null =>
    controllers.get(workspaceId)?.controller.sessionStore ?? null;
  const listSessionTaskIds = (scope: WorkspaceRef) =>
    getStore(scope.workspaceId)?.listSessionTaskIds(scope) ?? [];
  const removeTaskSessions = (scope: WorkspaceRef, taskIds: string[]) =>
    getStore(scope.workspaceId)?.removeTaskSessions(scope, taskIds);
  const subscribe: AgentSessionsStore["subscribe"] = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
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
      subscribe,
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
      getHandoffOperation: (identity) => selectedStore().getHandoffOperation(identity),
      getHandoffBaseline: () => selectedStore().getHandoffBaseline(),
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
      controllers.set(workspaceId, {
        controller,
        stop: current?.stop ?? controller.sessionStore.subscribe(notify),
      });
      notify();
    },
    release: (workspaceId: string) => {
      controllers.get(workspaceId)?.stop();
      controllers.delete(workspaceId);
      notify();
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
