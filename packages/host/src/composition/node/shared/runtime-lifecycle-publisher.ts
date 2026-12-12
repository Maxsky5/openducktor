import {
  isDefaultRuntimeProfileId,
  type AgentSessionLiveEnvelope,
  type HostMcpBridgeStatus,
  type HostRuntimeStatus,
  type RuntimeProfileEntry,
} from "@openducktor/contracts";
import { createRuntimeImpactTracker } from "@openducktor/runtime-orchestration";
import { HostResourceError } from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";

export const createLiveSessionPublisher =
  (eventBus: Pick<HostEventBusPort, "publish"> | undefined) =>
  (envelope: AgentSessionLiveEnvelope): void => {
    if (!eventBus) {
      throw new HostResourceError({
        resource: "host-event-bus",
        operation: "agent-session-live.publish",
        message: "Live agent-session events require a configured host event bus.",
      });
    }
    eventBus.publish({ channel: "openducktor://agent-session-live-event", payload: envelope });
  };

/**
 * Sends `runtime_impact_changed` on the host-level channel when a session joins, leaves, or
 * changes a reviewed field. Session events are repository scoped, but restart and settings
 * reviews cover every workspace. Transcript and context updates send nothing.
 */
export const createRuntimeImpactSignal = (eventBus: Pick<HostEventBusPort, "publish">) => {
  const changed = createRuntimeImpactTracker();
  return (envelope: AgentSessionLiveEnvelope): void => {
    const impact = changed(envelope);
    if (impact.runtimeKinds.length === 0) return;
    const payload: Extract<
      Parameters<HostEventBusPort["publish"]>[0],
      { channel: "openducktor://runtime-changed" }
    >["payload"] =
      impact.runtimeProfileIds.length > 0
        ? {
            type: "runtime_impact_changed",
            runtimeKinds: impact.runtimeKinds,
            runtimeProfileIds: impact.runtimeProfileIds,
          }
        : {
            type: "runtime_impact_changed",
            runtimeKinds: impact.runtimeKinds,
          };
    eventBus.publish({
      channel: "openducktor://runtime-changed",
      payload,
    });
  };
};

/**
 * Publishes host runtime profile status on the host-level channel. Always emits
 * `runtime_profile_changed` and emits legacy `runtime_changed` for default profiles only.
 */
export const createRuntimeStatusPublisher =
  (eventBus: Pick<HostEventBusPort, "publish">, hostInstanceId: string) =>
  (profile: RuntimeProfileEntry, status: HostRuntimeStatus | null): void => {
    eventBus.publish({
      channel: "openducktor://runtime-changed",
      payload: { type: "runtime_profile_changed", hostInstanceId, profile },
    });
    if (status !== null && isDefaultRuntimeProfileId(profile.runtimeKind, profile.id)) {
      eventBus.publish({
        channel: "openducktor://runtime-changed",
        payload: { type: "runtime_changed", hostInstanceId, status },
      });
    }
  };

/** Publishes the MCP host bridge status on the host-level runtime channel. */
export const createMcpBridgeStatusPublisher =
  (eventBus: Pick<HostEventBusPort, "publish">, hostInstanceId: string) =>
  (status: HostMcpBridgeStatus): void => {
    eventBus.publish({
      channel: "openducktor://runtime-changed",
      payload: { type: "mcp_bridge_changed", hostInstanceId, status },
    });
  };
