import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import { type AgentDeliveryAvailability, resolveRuntimeGoalAvailability } from "@openducktor/core";
import { useMemo } from "react";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
import { isHostRuntimeLifecycleBusy } from "../../lib/host-runtime-status";
import { useHostRuntimeStatusContext } from "../session-contexts";
import { MISSING_RUNTIME_REASON } from "../send/agent-message-send-policy";

const MISSING_RUNTIME: AgentDeliveryAvailability = {
  available: false,
  reason: MISSING_RUNTIME_REASON,
};

/**
 * `versionPending` is true while the runtime starts, because the host reads its version then. The
 * goals are not available yet, but the `reason` about the version does not apply.
 */
type RuntimeGoalAvailability = AgentDeliveryAvailability & { versionPending?: boolean };

/** Tells if the runtime of a kind or profile has native goals, with its read version. */
export const useRuntimeGoalAvailability = (
  runtimeKind: RuntimeKind | null,
  runtimeProfileId?: RuntimeProfileId | null,
): RuntimeGoalAvailability | null => {
  const { allRuntimeDefinitions } = useRuntimeAvailabilityContext();
  const { statusByKind, statusByProfileId } = useHostRuntimeStatusContext();
  const resolvedProfileId = runtimeKind
    ? resolveRuntimeProfileId(runtimeKind, runtimeProfileId ?? undefined)
    : null;
  const profileStatus = resolvedProfileId ? statusByProfileId?.[resolvedProfileId] : undefined;
  const kindStatus = runtimeKind ? statusByKind[runtimeKind] : undefined;
  const version = profileStatus?.version ?? kindStatus?.version ?? null;
  const state = (profileStatus ?? kindStatus)?.state;
  const isStarting = state !== undefined && isHostRuntimeLifecycleBusy(state);
  return useMemo(() => {
    if (!runtimeKind) return null;
    const descriptor = allRuntimeDefinitions.find(({ kind }) => kind === runtimeKind);
    if (!descriptor) return MISSING_RUNTIME;
    const versionPending =
      version === null &&
      isStarting &&
      descriptor.capabilities.goals.minimumRuntimeVersion !== null;
    return { ...resolveRuntimeGoalAvailability(descriptor, version), versionPending };
  }, [allRuntimeDefinitions, isStarting, runtimeKind, version]);
};

/** Tells if the runtime of a selected session has goals. Without a session, it has none. */
export const useSessionGoalsAvailable = (
  session: Pick<AgentSessionState, "runtimeKind" | "runtimeProfileId"> | null,
): boolean =>
  useRuntimeGoalAvailability(session?.runtimeKind ?? null, session?.runtimeProfileId)?.available ===
  true;
