import type { RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostInvariantError, HostResourceError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
  AgentSessionRuntimeAdapterPort,
} from "../../ports/agent-session-live-adapter-port";

/** Holds at most one shared live adapter for each runtime profile. */
export const createLiveSessionAdapterRegistry = (): AgentSessionLiveAdapterRegistryPort => {
  const adaptersByRuntimeId = new Map<string, AgentSessionLiveAdapterPort>();
  const requireControlAdapter = (
    adapter: AgentSessionLiveAdapterPort,
  ): Effect.Effect<
    AgentSessionRuntimeAdapterPort,
    HostResourceError<{ readonly runtimeId: string }>
  > => {
    if (adapter.supportsSessionControl) {
      return Effect.succeed(adapter);
    }
    return Effect.fail(
      new HostResourceError<{ readonly runtimeId: string }>({
        resource: "agent_session_control_adapter",
        operation: "resolveControl",
        message: `Live runtime '${adapter.binding.runtimeId}' does not provide session control.`,
        details: { runtimeId: adapter.binding.runtimeId },
      }),
    );
  };
  const findForProfile = (runtimeProfileId: RuntimeProfileId) =>
    [...adaptersByRuntimeId.values()].find(
      (adapter) => adapter.binding.runtimeProfileId === runtimeProfileId,
    );

  const resolveForScope: AgentSessionLiveAdapterRegistryPort["resolveForScope"] = (scope) =>
    Effect.gen(function* () {
      const profileId = scope.runtimeProfileId;
      const adapter = findForProfile(profileId);
      if (!adapter || adapter.binding.runtimeKind !== scope.runtimeKind) {
        return yield* Effect.fail(
          new HostResourceError({
            resource: "agent_session_live_adapter",
            operation: "resolveForScope",
            message: `The ${scope.runtimeKind} runtime profile '${profileId}' is not running. Check Diagnostics, then restart the runtime profile.`,
            details: { scope, runtimeProfileId: profileId },
          }),
        );
      }
      return adapter;
    });

  return {
    register: (adapter) =>
      Effect.gen(function* () {
        const runtimeId = adapter.binding.runtimeId;
        if (adaptersByRuntimeId.has(runtimeId)) {
          return yield* Effect.fail(
            new HostInvariantError({
              invariant: "agent_session_live_runtime_registered_once",
              message: `Live-session adapter is already registered for runtime '${runtimeId}'.`,
              details: { runtimeId },
            }),
          );
        }
        const existing = findForProfile(adapter.binding.runtimeProfileId);
        if (existing) {
          return yield* Effect.fail(
            new HostInvariantError({
              invariant: "agent_session_live_profile_registered_once",
              message: `A ${adapter.binding.runtimeKind} live runtime is already registered for profile '${adapter.binding.runtimeProfileId}'.`,
              details: {
                runtimeKind: adapter.binding.runtimeKind,
                runtimeProfileId: adapter.binding.runtimeProfileId,
                currentRuntimeId: existing.binding.runtimeId,
                rejectedRuntimeId: runtimeId,
              },
            }),
          );
        }
        adaptersByRuntimeId.set(runtimeId, adapter);
      }),
    remove: (runtimeId) =>
      Effect.sync(() => {
        const adapter = adaptersByRuntimeId.get(runtimeId) ?? null;
        adaptersByRuntimeId.delete(runtimeId);
        return adapter;
      }),
    list: () => [...adaptersByRuntimeId.values()],
    resolveForScope,
    resolveControlForScope: (scope) =>
      resolveForScope(scope).pipe(Effect.flatMap(requireControlAdapter)),
  };
};
