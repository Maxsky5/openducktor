import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { type AgentDeliveryAvailability, resolveRuntimeGoalAvailability } from "@openducktor/core";
import { useMemo } from "react";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
import { readRuntimeProfileStatus } from "../../lib/runtime-readiness";
import { useHostRuntimeStatusContext } from "../session-contexts";
import { MISSING_RUNTIME_REASON } from "../send/agent-message-send-policy";

const MISSING_RUNTIME: AgentDeliveryAvailability = {
  available: false,
  reason: MISSING_RUNTIME_REASON,
};

/** Tells if the runtime of a kind or profile has native goals, with its read version. */
export const useRuntimeGoalAvailability = (
  runtimeKind: RuntimeKind | null,
  runtimeProfileId?: RuntimeProfileId | null,
  runnerId?: string | null,
): AgentDeliveryAvailability | null => {
  const { allRuntimeDefinitions: runtimeDefinitions } = useRuntimeAvailabilityContext(runnerId);
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  const version = runtimeKind
    ? (readRuntimeProfileStatus(runtimeStatus, runtimeKind, runtimeProfileId)?.version ?? null)
    : null;
  return useMemo(() => {
    if (!runtimeKind) return null;
    const descriptor = runtimeDefinitions.find(({ kind }) => kind === runtimeKind);
    return descriptor ? resolveRuntimeGoalAvailability(descriptor, version) : MISSING_RUNTIME;
  }, [runtimeDefinitions, runtimeKind, version]);
};
