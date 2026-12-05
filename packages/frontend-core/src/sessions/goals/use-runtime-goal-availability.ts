import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import { type AgentDeliveryAvailability, resolveRuntimeGoalAvailability } from "@openducktor/core";
import { useMemo } from "react";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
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
): AgentDeliveryAvailability | null => {
  const { allRuntimeDefinitions } = useRuntimeAvailabilityContext();
  const { statusByKind, statusByProfileId } = useHostRuntimeStatusContext();
  const resolvedProfileId = runtimeKind
    ? resolveRuntimeProfileId(runtimeKind, runtimeProfileId ?? undefined)
    : null;
  const version = runtimeKind
    ? ((resolvedProfileId ? statusByProfileId?.[resolvedProfileId]?.version : undefined) ??
      statusByKind[runtimeKind]?.version ??
      null)
    : null;
  return useMemo(() => {
    if (!runtimeKind) return null;
    const descriptor = allRuntimeDefinitions.find(({ kind }) => kind === runtimeKind);
    return descriptor ? resolveRuntimeGoalAvailability(descriptor, version) : MISSING_RUNTIME;
  }, [allRuntimeDefinitions, runtimeKind, version]);
};

/** Tells if the runtime of a selected session has goals. Without a session, it has none. */
export const useSessionGoalsAvailable = (
  session: Pick<AgentSessionState, "runtimeKind" | "runtimeProfileId"> | null,
): boolean =>
  useRuntimeGoalAvailability(session?.runtimeKind ?? null, session?.runtimeProfileId)?.available ===
  true;
