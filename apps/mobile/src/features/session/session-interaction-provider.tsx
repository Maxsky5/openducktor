import { runtimeReadinessTargetForRuntime } from "@openducktor/frontend-core/lib/runtime-readiness";
import { useRuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import { useAgentSessionReadModelStateContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type ReactElement, type ReactNode, useMemo } from "react";
import { useCommandGate } from "@/host-session/active-session-context";
import { resolveSessionInteraction } from "./session-interaction-model";
import {
  type SessionInteraction,
  SessionScreenProvider,
  type SessionTarget,
} from "./session-target";
import { useSessionSelector } from "./use-session-selector";
import { useSessionPreparation } from "./use-session-preparation";

const selectPresent = (session: AgentSessionState | null): boolean => session !== null;

export function SessionInteractionProvider({
  target,
  focusPendingInput,
  startupAttemptId,
  children,
}: {
  target: SessionTarget;
  children: ReactNode;
  focusPendingInput: boolean;
  startupAttemptId: string | null;
}): ReactElement {
  const gate = useCommandGate();
  const readModel = useAgentSessionReadModelStateContext();
  const readiness = useRuntimeReadiness({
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
  const sessionPresent = useSessionSelector(target.identity, selectPresent, Object.is);
  const readModelState = readModel.sessionReadModelLoadState;
  const readModelReady = readModelState.kind === "ready";
  const preparation = useSessionPreparation(
    target,
    gate.open && sessionPresent && readModelReady && runtimeReadiness.state === "ready",
  );
  const faultMessage = readModel.getSessionFault(target.identity)?.message ?? null;
  const { canInteract, blockedReason, isPreparing, reasonShown } = resolveSessionInteraction({
    readOnly: target.readOnly,
    archived: target.owner.kind === "chat" && target.owner.record.archivedAt !== null,
    gateOpen: gate.open,
    runtimeReadiness,
    readModelReady,
    readModelFailure: readModelState.kind === "failed" ? readModelState.message : null,
    sessionPresent,
    faultMessage,
    preparation,
  });
  const interaction = useMemo<SessionInteraction>(
    () => ({ canInteract, blockedReason, isPreparing, reasonShown, runtimeReadiness }),
    [blockedReason, canInteract, isPreparing, reasonShown, runtimeReadiness],
  );
  return (
    <SessionScreenProvider
      target={target}
      interaction={interaction}
      focusPendingInput={focusPendingInput}
      startupAttemptId={startupAttemptId}
    >
      {children}
    </SessionScreenProvider>
  );
}
