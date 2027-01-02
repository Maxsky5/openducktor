import { isUnusedWorkspaceSession } from "@openducktor/contracts";
import { runtimeReadinessTargetForRuntime } from "@openducktor/frontend-core/lib/runtime-readiness";
import { useRuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import { useAgentSessionReadModelStateContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { useRuntimeTranscriptSessionHistory } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-session-history";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type PropsWithChildren, type ReactElement, type ReactNode, useMemo } from "react";
import { useRoute } from "expo-router/react-navigation";
import { useCommandGate } from "@/host-session/active-session-context";
import { resolveSessionInteraction } from "./session-interaction-model";
import {
  type SessionInteraction,
  SessionScreenProvider,
  type SessionScreenValue,
  type SessionTarget,
} from "./session-target";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import { useSessionPreparation } from "./use-session-preparation";
import { historyNeedsRefresh } from "./session-transcript-state";

const selectSessionAccess = (session: AgentSessionState | null) => ({
  sessionPresent: session !== null,
  historyNeedsRefresh: session !== null && historyNeedsRefresh(session),
});

export function SessionInteractionProvider({
  target,
  closing,
  focusPendingInput,
  startupAttemptId,
  children,
}: {
  target: SessionTarget;
  closing: boolean;
  children: ReactNode;
  focusPendingInput: boolean;
  startupAttemptId: string | null;
}): ReactElement {
  const gate = useCommandGate();
  const readModel = useAgentSessionReadModelStateContext(target.identity.runnerId);
  const readiness = useRuntimeReadiness({
    runnerId: target.identity.runnerId,
    hasWorkspace: true,
    runtimeTarget: runtimeReadinessTargetForRuntime(
      target.identity.runtimeKind,
      target.runtimeProfileId,
    ),
  });
  // The hook returns a new object on each render. Keep one per value, so context readers stay put.
  const runtimeReadiness = useMemo(
    () => ({
      state: readiness.state,
      message: readiness.message,
      isLoadingChecks: readiness.isLoadingChecks,
      refreshChecks: readiness.refreshChecks,
    }),
    [readiness.isLoadingChecks, readiness.message, readiness.refreshChecks, readiness.state],
  );
  const access = useSessionSelector(target.identity, selectSessionAccess);
  const readModelState = readModel.sessionReadModelLoadState;
  const readModelReady = readModelState.kind === "ready";
  const { isPreloaded } = useRoute();
  const preparation = useSessionPreparation(
    target,
    !isPreloaded &&
      !target.worktreeUnavailable &&
      !closing &&
      gate.open &&
      access.sessionPresent &&
      readModelReady &&
      runtimeReadiness.state === "ready",
  );
  const faultMessage = readModel.getSessionFault(target.identity)?.message ?? null;
  const archived = target.owner.kind === "chat" && target.owner.record.archivedAt !== null;
  const { canInteract, blockedReason, reasonShown, settling } = resolveSessionInteraction({
    readOnly: target.readOnly,
    archived,
    gateOpen: gate.open,
    runtimeReadiness,
    readModelReady,
    readModelFailure: readModelState.kind === "failed" ? readModelState.message : null,
    ...access,
    faultMessage,
    preparation,
  });
  const awaitsReopen =
    !preparation.ready &&
    preparation.error === null &&
    !target.readOnly &&
    !target.worktreeUnavailable &&
    target.owner.kind === "chat" &&
    !archived &&
    isUnusedWorkspaceSession(target.owner.record);
  const interaction = useMemo<SessionInteraction>(
    () => ({ canInteract, blockedReason, reasonShown, settling, awaitsReopen, runtimeReadiness }),
    [awaitsReopen, blockedReason, canInteract, reasonShown, runtimeReadiness, settling],
  );
  const Provider = archived ? ArchivedChatProvider : SessionScreenProvider;
  return (
    <Provider
      target={target}
      closing={closing}
      interaction={interaction}
      focusPendingInput={focusPendingInput}
      startupAttemptId={startupAttemptId}
    >
      {children}
    </Provider>
  );
}

/** Archived chats have no live store entry. Share one history read with the transcript and its menu. */
function ArchivedChatProvider(props: PropsWithChildren<SessionScreenValue>) {
  const { identity, runtimeProfileId, sessionScope, workspace } = props.target;
  const archive = useRuntimeTranscriptSessionHistory({
    isOpen: true,
    workspaceId: workspace.workspaceId,
    target: { ...identity, runtimeProfileId, sessionScope },
    runtimeReadinessState: props.interaction.runtimeReadiness.state,
    liveSession: null,
  });
  return <SessionScreenProvider {...props} archive={archive} />;
}
