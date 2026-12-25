import type { RuntimeProfileId } from "@openducktor/contracts";
import type {
  RUNTIME_OPERATIONS,
  RUNTIME_QUERY_OPERATIONS,
  WORKTREE_GATE_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import type { OperationHandlers } from "../runner-link-operations";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { RuntimeQueryAdapterRegistry } from "../../../ports/runtime-query-adapter-port";
import type { RuntimeQueryReadPort } from "../../../ports/runtime-query-read-port";

/** The shared runtimes of the runner and the reads of their runtime adapters. */
export type NodeRunnerRuntimes = {
  /** The shared runtimes of the runner. */
  readonly runtimeRegistry: Pick<
    RuntimeRegistryPort,
    "status" | "requireReady" | "probeSessionStatus" | "stopSession"
  >;
  /** Waits for the first start of a profile. Call it only without a gate or a lane. */
  readonly waitForRuntimeStart: (runtimeProfileId: RuntimeProfileId) => Effect.Effect<void>;
  readonly queryAdapters: RuntimeQueryAdapterRegistry;
  /** Stops every shared runtime, in the host shutdown. */
  readonly stopRuntimes: () => Effect.Effect<void, Error>;
};

/** Runs the `runtime.*` operations of the server with the shared runtimes of the runner. */
export const createRuntimeOperationHandlers = ({
  runtimeRegistry,
  waitForRuntimeStart,
}: Pick<NodeRunnerRuntimes, "runtimeRegistry" | "waitForRuntimeStart">): OperationHandlers<
  typeof RUNTIME_OPERATIONS
> => ({
  "runtime.status": ({ runtimeProfileId }) => runtimeRegistry.status(runtimeProfileId),
  // The server checks the readiness before a launch.
  "runtime.requireReady": ({ runtimeProfileId }) =>
    Effect.andThen(
      waitForRuntimeStart(runtimeProfileId),
      runtimeRegistry.requireReady(runtimeProfileId),
    ),
  "runtime.probeSessionStatus": ({ target }) => runtimeRegistry.probeSessionStatus(target),
  "runtime.stopSession": ({ target }) => runtimeRegistry.stopSession(target),
});

/**
 * Runs the `runtimeQuery.*` operations of the server. Each read runs in one call with `reads`, and
 * the adapter resolve gives the binding of an adapter to the session import.
 */
export const createRuntimeQueryOperationHandlers = (
  { queryAdapters }: Pick<NodeRunnerRuntimes, "queryAdapters">,
  reads: RuntimeQueryReadPort,
): OperationHandlers<typeof RUNTIME_QUERY_OPERATIONS> => ({
  "runtimeQuery.resolveAdapter": ({ scope }) =>
    queryAdapters.resolveForScope(scope).pipe(Effect.map((adapter) => ({ ...adapter.binding }))),
  "runtimeQuery.loadRuntimeCatalog": ({ input }) => reads.loadRuntimeCatalog(input),
  "runtimeQuery.searchFiles": ({ input }) => reads.searchFiles(input),
  "runtimeQuery.loadSessionHistory": ({ input, access }) => reads.loadSessionHistory(input, access),
  "runtimeQuery.loadSessionTodos": ({ input, access }) => reads.loadSessionTodos(input, access),
  "runtimeQuery.loadSessionMcpServers": ({ input }) => reads.loadSessionMcpServers(input),
  "runtimeQuery.loadSessionDiff": ({ input }) => reads.loadSessionDiff(input),
  "runtimeQuery.loadFileStatus": ({ input }) => reads.loadFileStatus(input),
});

/**
 * Runs the worktree gate holds of the server. Each call holds its gates until the server cancels it
 * or the link closes. A hold never waits on the server while it holds a gate.
 */
export const createWorktreeGateOperationHandlers = (
  gates: Pick<WorktreeGates, "acquireWorktreeLifecycle" | "acquireWorktreeRead">,
): OperationHandlers<typeof WORKTREE_GATE_OPERATIONS> => ({
  "worktreeGate.hold": ({ paths, mode }, _signal, emit) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (mode === "write") yield* gates.acquireWorktreeLifecycle(paths);
        else
          yield* Effect.forEach(paths, (path) => gates.acquireWorktreeRead(path), {
            discard: true,
          });
        emit?.({ type: "held" });
        // The cancel of the call or the closed link interrupts this wait and releases the gates.
        return yield* Effect.never;
      }),
    ),
});
