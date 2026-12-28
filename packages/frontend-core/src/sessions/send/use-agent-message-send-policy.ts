import { useCallback, useLayoutEffect, useRef } from "react";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
import {
  useAgentSessionReadModelStateContext,
  useHostRuntimeStatusContext,
} from "../session-contexts";
import type { AgentMessageSendOptions } from "../../types/agent-orchestrator";
import { sessionReadModelForRunner } from "../../types/agent-session-read-model";
import { getAgentMessageSendBlockedReason } from "./agent-message-send-policy";
import {
  deriveRuntimeReadiness,
  runtimeReadinessTargetForRuntime,
} from "../../lib/runtime-readiness";

export function useAgentMessageSendPolicy(): NonNullable<
  AgentMessageSendOptions["assertCanSubmit"]
> {
  const runtime = useRuntimeAvailabilityContext();
  const runtimeStatus = useHostRuntimeStatusContext();
  const readModel = useAgentSessionReadModelStateContext();
  const current = useRef({ runtime, runtimeStatus, readModel });
  useLayoutEffect(() => {
    current.current = { runtime, runtimeStatus, readModel };
  }, [runtime, runtimeStatus, readModel]);
  return useCallback<NonNullable<AgentMessageSendOptions["assertCanSubmit"]>>((session): void => {
    const { runtime, runtimeStatus, readModel } = current.current;
    const fault = readModel.getSessionFault(session);
    const reason = getAgentMessageSendBlockedReason({
      session,
      runtime:
        runtime.allRuntimeDefinitions.find((entry) => entry.kind === session.runtimeKind) ?? null,
      readiness: deriveRuntimeReadiness({
        hasWorkspace: true,
        runtimeDefinitions: runtime.allRuntimeDefinitions,
        isLoadingRuntimeDefinitions: runtime.isLoadingRuntimeDefinitions,
        runtimeDefinitionsError: runtime.runtimeDefinitionsError,
        runtimeStatus: runtimeStatus.forRunner?.(session.runnerId) ?? runtimeStatus,
        runtimeTarget: runtimeReadinessTargetForRuntime(
          session.runtimeKind,
          session.runtimeProfileId,
        ),
      }),
      readModel: sessionReadModelForRunner(readModel, session.runnerId),
      readOnlyReason: fault?.source === "workspace-target" ? fault.message : null,
      pending: false,
    });
    if (reason) throw new Error(reason);
  }, []);
}
