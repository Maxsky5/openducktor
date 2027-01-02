import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useSessionRuntimeData } from "@openducktor/frontend-core/sessions/agent-orchestrator/hooks/use-session-runtime-data";
import { isFreshCodexSessionAwaitingKickoff } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/fresh-codex-session";
import type { SessionRuntimeDataTarget } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-data-refs";
import { useAgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { SelectedSessionRuntimeData } from "@openducktor/frontend-core/types/selected-session-runtime-data";
import { useMemo } from "react";
import {
  useSessionAwaitsReopen,
  useSessionRuntimeReadiness,
  useSessionTarget,
} from "./session-target";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";

type RuntimeDataInput = {
  selectedModel: AgentSessionState["selectedModel"];
  /** The session only while it waits for its first Codex message, for the todo read rule. */
  awaitingKickoff: AgentSessionState | null;
};

const ABSENT: RuntimeDataInput = Object.freeze({ selectedModel: null, awaitingKickoff: null });

const selectRuntimeDataInput = (session: AgentSessionState | null): RuntimeDataInput =>
  session
    ? {
        selectedModel: session.selectedModel,
        awaitingKickoff: isFreshCodexSessionAwaitingKickoff(session) ? session : null,
      }
    : ABSENT;

/**
 * The model catalog and Session Todos of the open session. Header, panels, and composer call it;
 * TanStack Query shares the reads. A Read-only Session View reads no runtime data.
 */
export function useSessionRuntimeInfo(): SelectedSessionRuntimeData {
  const target = useSessionTarget();
  const runtimeReadiness = useSessionRuntimeReadiness();
  const awaitsReopen = useSessionAwaitsReopen();
  const { allRuntimeDefinitions: runtimeDefinitions, loadRepoRuntimeCatalog } =
    useRuntimeAvailabilityContext(target.identity.runnerId);
  const { readSessionTodos } = useAgentOperationsContext();
  const input = useSessionSelector(target.identity, selectRuntimeDataInput);
  const selectedSession = useMemo<SessionRuntimeDataTarget | null>(() => {
    if (target.readOnly) return null;
    return {
      identity: target.identity,
      sessionAssociation: target.sessionAssociation,
      selectedModel: input.selectedModel,
      runtimeProfileId: target.runtimeProfileId,
    };
  }, [
    input.selectedModel,
    target.identity,
    target.readOnly,
    target.runtimeProfileId,
    target.sessionAssociation,
  ]);
  return useSessionRuntimeData({
    enabled: !target.worktreeUnavailable && !awaitsReopen,
    workspaceId: target.workspace.workspaceId,
    selectedSession,
    sessionState: input.awaitingKickoff,
    runtimeDefinitions,
    runtimeReadinessState: runtimeReadiness.state,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
    readSessionTodos,
  });
}
