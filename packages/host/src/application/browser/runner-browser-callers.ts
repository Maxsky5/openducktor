import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import type { OdtCallerChain } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { ServerLinkPort } from "../../ports/server-request-port";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import type { CallerChainResolver } from "../agent-sessions/caller-chain-resolver";
import { unmanagedCaller } from "../agent-sessions/managed-caller-error";
import type { ManagedCallerResolver } from "../agent-sessions/managed-caller-resolver";
import type { SavedOwnerResolver } from "../agent-sessions/saved-owner-resolver";

type Grant = { workspaceId: string; chain: OdtCallerChain; owner?: RuntimeSessionOwner };

/** Only an uninterrupted live caller may use its verified browser owner while the link is down. */
export function createRunnerBrowserCallers(
  chains: CallerChainResolver,
  owners: SavedOwnerResolver,
  link: Pick<ServerLinkPort, "connection">,
) {
  const grants = new WeakMap<object, Map<string, Grant>>();
  const resolve: ManagedCallerResolver["resolve"] = (input) =>
    Effect.gen(function* () {
      const connection = link.connection;
      const { workspaceId, caller } = input;
      const chain = yield* chains.resolve({ ...input, requireLive: !!connection });
      if (!connection) return yield* owners.resolve({ workspaceId, chain });
      let active = grants.get(connection);
      if (!active) {
        active = new Map();
        grants.set(connection, active);
      }
      const key = JSON.stringify([
        workspaceId,
        chain.runnerId,
        chain.runtimeKind,
        caller,
        chain.sessionChain,
      ]);
      if (!connection.online) {
        const owner = active.get(key)?.owner;
        if (!owner || connection !== link.connection)
          return yield* unmanagedCaller(
            caller,
            "has no verified browser owner. Reconnect the runner",
          );
        return owner;
      }
      const grant: Grant = active.get(key) ?? { workspaceId, chain };
      active.set(key, grant);
      const owner = yield* owners.resolve({ workspaceId, chain }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            // Only a dropped link can leave the last verified owner in force.
            if (connection.online || error._tag !== "HostOperationError") active.delete(key);
          }),
        ),
      );
      grant.owner = owner;
      return owner;
    });
  const observe = (event: AgentSessionLiveEnvelope) => {
    const active = link.connection && grants.get(link.connection);
    if (!active) return;
    if (event.type === "snapshot") {
      for (const [key, { workspaceId, chain }] of active) {
        if (
          workspaceId === event.workspaceId &&
          chain.runnerId === event.runnerId &&
          chain.sessionChain.some(
            (id) =>
              !event.sessions.some(
                (s) =>
                  s.ref.runtimeKind === chain.runtimeKind &&
                  s.ref.externalSessionId === id &&
                  !s.statusUnavailableReason,
              ),
          )
        )
          active.delete(key);
      }
      return;
    }
    const ref =
      event.type === "session_removed"
        ? event.ref
        : event.type === "session_upsert" && event.session.statusUnavailableReason
          ? event.session.ref
          : null;
    if (!ref) return;
    for (const [key, { workspaceId, chain }] of active)
      if (
        workspaceId === ref.workspaceId &&
        chain.runnerId === ref.runnerId &&
        chain.runtimeKind === ref.runtimeKind &&
        chain.sessionChain.includes(ref.externalSessionId)
      )
        active.delete(key);
  };
  return { resolve, observe };
}
