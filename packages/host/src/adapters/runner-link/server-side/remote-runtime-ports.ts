import {
  RUNNER_FIRST_START_WAIT_CAPABILITY,
  type RunnerOperationInput,
  type RunnerOperationName,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { WorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { HOST_ERRORS, HostResourceError, keepOr } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import type { RuntimeRegistryCallsPort } from "../../../ports/runtime-registry-port";
import type {
  RuntimeQueryReadPort,
  RuntimeQuerySessionAccess,
} from "../../../ports/runtime-query-read-port";
import {
  RuntimeQueryError,
  runtimeQueryError,
  type RuntimeQueryIdentity,
} from "../../../ports/runtime-query-error";
import { runnerCaller } from "../link-caller";
import { holdOverLink } from "../link-hold";

/** The shared runtimes of the runner for the server. Each call is a `runtime.*` operation. */
const createRemoteRuntimeRegistry = (
  runner: RunnerPort,
  capabilities: ReadonlySet<string>,
): RuntimeRegistryCallsPort => {
  const canWait = capabilities.has(RUNNER_FIRST_START_WAIT_CAPABILITY);
  const call = runnerCaller(runner, HOST_ERRORS);
  return {
    // The port declares no failure, so a broken link is a defect here.
    status: (runtimeProfileId) =>
      runner.invoke("runtime.status", { runtimeProfileId }).pipe(Effect.orDie),
    // Without the wait, the call fails at once while the runtime starts.
    requireReady: (runtimeProfileId, options) =>
      runner.invoke("runtime.requireReady", { runtimeProfileId, ...(canWait && options) }).pipe(
        Effect.mapError(
          keepOr(
            HostResourceError,
            (failure) =>
              new HostResourceError({
                resource: "runtime",
                operation: "runtime.requireReady",
                message: failure.message,
                cause: failure,
              }),
          ),
        ),
      ),
    probeSessionStatus: (target) => call("runtime.probeSessionStatus", { target }),
    stopSession: (target) => call("runtime.stopSession", { target }).pipe(Effect.asVoid),
  };
};

const toQueryError = (operation: string, input: RuntimeQueryIdentity) =>
  keepOr(RuntimeQueryError, (failure) =>
    runtimeQueryError(operation, input, "runtime_unavailable", failure.message, failure),
  );

/** The session access of a read as JSON. */
const accessJson = (access: RuntimeQuerySessionAccess) =>
  access.kind === "task"
    ? {
        ...access,
        records: access.records.map(
          ({ externalSessionId, runtimeKind, workingDirectory, role, runtimeProfileId }) => ({
            externalSessionId,
            runtimeKind,
            workingDirectory,
            role,
            runtimeProfileId,
          }),
        ),
      }
    : access;

/**
 * The runtime query reads of the runner for the server. Each read is one `runtimeQuery.*`
 * operation, which holds the worktree read gate on the runner for the whole read.
 */
export const createRemoteRuntimeQueryReads = (runner: RunnerPort): RuntimeQueryReadPort => {
  const query = <Name extends RunnerOperationName>(
    name: Name,
    input: RunnerOperationInput<Name>,
    identity: RuntimeQueryIdentity,
  ) => runner.invoke(name, input).pipe(Effect.mapError(toQueryError(name, identity)));
  return {
    loadRuntimeCatalog: (input) => query("runtimeQuery.loadRuntimeCatalog", { input }, input),
    searchFiles: (input) => query("runtimeQuery.searchFiles", { input }, input),
    loadSessionHistory: (input, access) =>
      query("runtimeQuery.loadSessionHistory", { input, access: accessJson(access) }, input),
    loadSessionTodos: (input, access) =>
      query("runtimeQuery.loadSessionTodos", { input, access: accessJson(access) }, input),
    loadSessionMcpServers: (input) => query("runtimeQuery.loadSessionMcpServers", { input }, input),
    loadSessionDiff: (input) => query("runtimeQuery.loadSessionDiff", { input }, input),
    loadFileStatus: (input) => query("runtimeQuery.loadFileStatus", { input }, input),
  };
};

/**
 * The worktree gates of the runner for the server. Each hold is one `worktreeGate.hold` call, which
 * holds the gates until the server cancels it or the link closes. The runner holds the gates of
 * each call with its own fiber, so the server keeps the reentrancy of a fiber itself: a fiber that
 * holds a path takes it again without a call.
 */
export const createRemoteWorktreeGates = (runner: RunnerPort): WorktreeGates => {
  // The paths that each server fiber holds, with the number of its holds.
  const held = new Map<number, Map<string, number>>();
  /**
   * Takes the gates of `paths` and returns their release. A hold that the runner does not grant is
   * a broken link, which ends the host.
   */
  const acquire = (
    paths: readonly string[],
    mode: "read" | "write",
  ): Effect.Effect<Effect.Effect<void>> =>
    Effect.withFiber((fiber) => {
      const keys = [...new Set(paths.map(normalizePathForComparison))].sort();
      const mine = held.get(fiber.id) ?? new Map<string, number>();
      const fresh = keys.filter((key) => !mine.has(key));
      const hold = () => {
        for (const key of keys) mine.set(key, (mine.get(key) ?? 0) + 1);
        held.set(fiber.id, mine);
      };
      const unhold = Effect.sync(() => {
        for (const key of keys) {
          const count = (mine.get(key) ?? 1) - 1;
          if (count > 0) mine.set(key, count);
          else mine.delete(key);
        }
        if (mine.size === 0) held.delete(fiber.id);
      });
      if (fresh.length === 0)
        return Effect.sync(() => {
          hold();
          return unhold;
        });
      return holdOverLink("runner", "worktreeGate.hold", (held: (value: void) => void) =>
        runner.invoke("worktreeGate.hold", { paths: fresh, mode }, { onEvent: () => held() }),
      ).pipe(
        Effect.orDie,
        Effect.map(({ release }) => {
          hold();
          return release.pipe(Effect.ensuring(unhold));
        }),
      );
    });
  const scoped = (paths: readonly string[], mode: "read" | "write") =>
    Effect.acquireRelease(acquire(paths, mode), (release) => release).pipe(Effect.asVoid);
  return {
    acquireWorktreeLifecycle: (paths) => scoped(paths, "write"),
    acquireWorktreeRead: (path) => scoped([path], "read"),
    runWorktreeRead: (path, read) =>
      Effect.acquireUseRelease(
        acquire([path], "read"),
        () => read,
        (release) => release,
      ),
  };
};

/** The runtimes of the runner for the server composition. */
export type ServerRuntimeLink = {
  readonly registry: RuntimeRegistryCallsPort;
  readonly queryReads: RuntimeQueryReadPort;
  /** The worktree gates of the runner, which each server hold keeps for the life of its call. */
  readonly worktreeGates: WorktreeGates;
};

export const createServerRuntimeLink = (
  runner: RunnerPort,
  capabilities: ReadonlySet<string>,
): ServerRuntimeLink => ({
  registry: createRemoteRuntimeRegistry(runner, capabilities),
  queryReads: createRemoteRuntimeQueryReads(runner),
  worktreeGates: createRemoteWorktreeGates(runner),
});
