import {
  type AgentSessionLiveSnapshot,
  type OdtCaller,
  RUNTIME_DESCRIPTORS_BY_KIND,
  RUNTIME_HOST_TRAITS_BY_KIND,
} from "@openducktor/contracts";
import type { OdtCallerChain, OdtCallerChainEnd } from "@openducktor/contracts/runner-link";
import { agentSessionRefsShareRuntimeStream } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterBinding,
  AgentSessionLiveAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import { unmanagedCaller } from "./managed-caller-error";

/** One shared runtime. Its live sessions carry the parent links of subagent sessions. */
type LiveSessionSource = Pick<AgentSessionLiveAdapterPort, "resolveCallerBinding"> & {
  readonly binding: Pick<AgentSessionLiveAdapterBinding, "runtimeKind">;
  listSnapshots(): Effect.Effect<
    ReadonlyArray<
      Pick<AgentSessionLiveSnapshot, "ref" | "parentExternalSessionId" | "statusUnavailableReason">
    >,
    HostError
  >;
};

type CallerChainResolverInput = { workspaceId: string; caller: OdtCaller; requireLive?: boolean };

/**
 * Reads the calling session of a tool call and its live ancestors on this runner. The runner knows
 * the live sessions; the server finds the saved owner in the chain.
 */
export type CallerChainResolver = {
  resolve(input: CallerChainResolverInput): Effect.Effect<OdtCallerChain, HostError>;
};

export type CreateCallerChainResolverInput = {
  /** The runner that runs the live sessions. */
  runnerId: string;
  liveSessions: { list(): ReadonlyArray<LiveSessionSource> };
};

/** A caller that names its runtime session. */
type RuntimeCaller = { runtime: OdtCaller["runtime"]; runtimeSessionId: string };

export const createCallerChainResolver = ({
  runnerId,
  liveSessions,
}: CreateCallerChainResolverInput): CallerChainResolver => {
  /**
   * The session that holds a caller binding. A runtime that starts the MCP process before the
   * session has an ID names a binding, and its live adapter resolves it.
   */
  const toRuntimeSessionCaller = (caller: OdtCaller): Effect.Effect<RuntimeCaller, HostError> => {
    if (!("callerBindingId" in caller)) return Effect.succeed(caller);
    return Effect.gen(function* () {
      const label = RUNTIME_DESCRIPTORS_BY_KIND[caller.runtime].label;
      if (RUNTIME_HOST_TRAITS_BY_KIND[caller.runtime].mcpCaller.source !== "process_binding")
        return yield* unmanagedCaller(caller, `names a caller binding, but ${label} uses none`);
      for (const source of liveSessions.list()) {
        // Only the live adapter of a runtime that uses caller bindings resolves them.
        if (source.binding.runtimeKind !== caller.runtime || !source.resolveCallerBinding) continue;
        const ref = yield* source.resolveCallerBinding(caller.callerBindingId);
        if (ref) return { runtime: caller.runtime, runtimeSessionId: ref.externalSessionId };
      }
      return yield* unmanagedCaller(caller, `is not open in a running ${label} runtime`);
    });
  };

  /**
   * Child session ID to parent session ID, for the live sessions of one workspace checkout. Null
   * marks a child with more than one parent.
   */
  const readParentLinks = (caller: RuntimeCaller, workspaceId: string) =>
    Effect.gen(function* () {
      const sources = liveSessions
        .list()
        .filter((source) => source.binding.runtimeKind === caller.runtime);
      const snapshots = yield* Effect.forEach(sources, (source) => source.listSnapshots());
      const parents = new Map<string, string | null>();
      const active = new Map<string, number>();
      for (const snapshot of snapshots.flat()) {
        if (
          agentSessionRefsShareRuntimeStream(snapshot.ref, {
            runnerId,
            workspaceId,
            runtimeKind: caller.runtime,
          })
        ) {
          const id = snapshot.ref.externalSessionId;
          if (!snapshot.statusUnavailableReason) active.set(id, (active.get(id) ?? 0) + 1);
          if (snapshot.parentExternalSessionId === undefined) continue;
          const previousParent = parents.get(snapshot.ref.externalSessionId);
          parents.set(
            snapshot.ref.externalSessionId,
            previousParent !== undefined && previousParent !== snapshot.parentExternalSessionId
              ? null
              : snapshot.parentExternalSessionId,
          );
        }
      }
      return { parents, active };
    });

  return {
    resolve: ({ workspaceId, caller: nativeCaller, requireLive }) =>
      Effect.gen(function* () {
        const caller = yield* toRuntimeSessionCaller(nativeCaller);
        // A subagent session calls with its own ID. Its live parent links lead to the root.
        const { parents, active } = yield* readParentLinks(caller, workspaceId);
        let sessionId = caller.runtimeSessionId;
        const sessionChain = [sessionId];
        let end: OdtCallerChainEnd | undefined;
        while (end === undefined) {
          const parentId = parents.get(sessionId);
          if (parentId === undefined) end = "root";
          else if (parentId === null) end = "conflicting_parent_links";
          else if (sessionChain.includes(parentId)) end = "cycle";
          else {
            sessionChain.push(parentId);
            sessionId = parentId;
          }
        }
        if (requireLive && (end !== "root" || sessionChain.some((id) => active.get(id) !== 1)))
          return yield* unmanagedCaller(
            nativeCaller,
            "does not have a unique live session on this runner. Reopen the session",
          );
        return { runnerId, runtimeKind: caller.runtime, nativeCaller, sessionChain, end };
      }),
  };
};
