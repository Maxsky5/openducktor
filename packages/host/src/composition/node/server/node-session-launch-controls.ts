import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../../effect/host-errors";
import type { SessionLaunchRuntimePort } from "../../../ports/session-launch-runtime-port";
import type { SessionLaunchControls } from "../../../application/agent-sessions/session-launch-types";

/**
 * Stop cancels launches that target the session, so a launch cannot send to it afterwards. Then it
 * revokes on the runner the work start checks that fail now, before it waits for the controls that
 * run now, so a control that still runs on the runner starts no new work.
 */
export const createNodeSessionLaunchControls = <
  Commands extends {
    stopSession: (
      ref: AgentSessionLiveRef,
      options?: { onValidated: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError> },
    ) => ReturnType<SessionLaunchRuntimePort["stopSession"]>;
  },
>(
  commands: Commands,
  services: SessionLaunchControls[],
  revokeStaleWorkStarts: () => Effect.Effect<void, HostError>,
  withDescendants?: import("../../../application/subagents/subagent-coordinator").SubagentCoordinator["withDescendants"],
) => ({
  commands: {
    ...commands,
    stopSession: (ref: AgentSessionLiveRef) => {
      const stop: import("../../../application/subagents/subagent-stop").StopWithValidation = (
        onValidated,
      ) =>
        commands.stopSession(ref, {
          onValidated: (canonical) =>
            Effect.sync(() => {
              for (const service of services) service.cancelSessionLaunches(canonical);
            }).pipe(
              Effect.andThen(revokeStaleWorkStarts()),
              Effect.andThen(() => onValidated(canonical)),
            ),
        });
      return withDescendants ? withDescendants(ref, stop) : stop(() => Effect.void);
    },
  },
  shutdown: () => Effect.forEach(services, (service) => service.shutdown(), { discard: true }),
});
