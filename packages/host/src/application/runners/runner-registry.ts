import {
  runnerSupportsWorkspace,
  type RunnerSummary,
  type RunnersListResult,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import type { RunnerRegistrationPort } from "../../ports/runner-registration-port";
import type {
  RunnerConnection,
  RunnerManagementPort,
  RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import { runnerFailure, stalledRunnerFailure } from "./runner-failure";

type Entry = {
  connection: RunnerConnection;
  status: "recovering" | "online";
  reason?: string;
  recovery: Deferred.Deferred<void>;
  /** The workspaces that the last binding change left on the runner, as far as events named them. */
  eventWorkspaces: Set<string>;
};

export const createRunnerRegistry = ({
  store,
  hostInstanceId,
  serverId,
  publish,
  notify,
}: {
  store: Omit<RunnerRegistrationPort, "previewForget" | "forget">;
  hostInstanceId: string;
  serverId: string;
  publish(list: RunnersListResult, bindingsChanged: boolean): void;
  notify(runnerId: string): Effect.Effect<void>;
}) => {
  const links = new Map<string, Entry>();
  /** Why the last recovery of a runner stopped. The cause stays visible until it is online. */
  const faults = new Map<string, string>();
  const listeners = new Set<(list: RunnersListResult) => void>();
  const subscribe = (listener: (list: RunnersListResult) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const snapshots = createSerialLane();
  let revision = 0;
  let serverUrl: string | null = null;
  const summarize = () =>
    Effect.gen(function* () {
      const registrations = yield* store.list();
      const runners = registrations.map(({ revokedAtMs, ...row }): RunnerSummary => {
        const entry = links.get(row.runnerId);
        const status = revokedAtMs !== null ? "revoked" : (entry?.status ?? "offline");
        const reason = status === "revoked" ? undefined : faults.get(row.runnerId);
        return {
          ...row,
          status,
          instanceId: entry?.connection.instanceId ?? null,
          capabilities: [...(entry?.connection.capabilities ?? [])],
          ...(reason && { reason }),
        };
      });
      return { serverId, hostInstanceId, revision, runners };
    });
  const list = () => snapshots.run(summarize());
  const publishList = (bindingsChanged = false) =>
    snapshots.run(
      Effect.gen(function* () {
        const snapshot = yield* summarize();
        snapshot.revision = ++revision;
        publish(snapshot, bindingsChanged);
        for (const listener of listeners) listener(snapshot);
        return snapshot;
      }),
    );
  const changed = (runnerId: string) => notify(runnerId).pipe(Effect.andThen(publishList()));
  const entryOf = (connection: RunnerConnection) => {
    const entry = links.get(connection.authority.runnerId);
    return entry?.connection === connection ? entry : undefined;
  };
  // A stalled link stays visible for diagnosis, but cannot publish events or finish pinned work.
  const isCurrent = (connection: RunnerConnection) => {
    const entry = entryOf(connection);
    return entry !== undefined && entry.reason === undefined;
  };
  const check: RunnerRegistryPort["check"] = (connection, workspaceId) =>
    Effect.gen(function* () {
      yield* store.authorize(connection.authority, workspaceId);
      const entry = entryOf(connection);
      if (!entry) return yield* runnerFailure(connection.authority.runnerId, "runner_offline");
      if (entry.reason !== undefined)
        return yield* stalledRunnerFailure(
          connection.authority.runnerId,
          connection.authority.kind,
          entry.reason,
        );
    });
  const checkEvent: RunnerRegistryPort["checkEvent"] = (connection, workspaceId) =>
    Effect.suspend(() => {
      const known = entryOf(connection)?.eventWorkspaces;
      if (isCurrent(connection) && (workspaceId === undefined || known?.has(workspaceId)))
        return Effect.void;
      return check(connection, workspaceId).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (workspaceId !== undefined) known?.add(workspaceId);
          }),
        ),
      );
    });
  const awaitOnline = (connection: RunnerConnection) =>
    Effect.gen(function* () {
      const entry = entryOf(connection);
      if (!entry) return false;
      yield* Deferred.await(entry.recovery);
      return isCurrent(connection) && entry.status === "online";
    });
  /** Waits until the recovery of a connected runner ended, for work that the recovery caused. */
  const awaitRecovery = (runnerId: string) =>
    Effect.suspend(() => {
      const entry = links.get(runnerId);
      return entry ? Deferred.await(entry.recovery) : Effect.void;
    });
  const resolve: RunnerRegistryPort["resolve"] = ({ runnerId, workspaceId }, capability) =>
    Effect.gen(function* () {
      const entry = links.get(runnerId);
      if (!entry) {
        const registration = (yield* store.list()).find((row) => row.runnerId === runnerId);
        return yield* runnerFailure(
          runnerId,
          !registration
            ? "runner_unknown"
            : registration.revokedAtMs !== null
              ? "runner_revoked"
              : "runner_offline",
          registration?.displayName,
        );
      }
      yield* check(entry.connection, workspaceId);
      if (entryOf(entry.connection)?.status !== "online")
        return yield* runnerFailure(runnerId, "runner_recovering");
      if (
        (capability && !entry.connection.capabilities.includes(capability)) ||
        (workspaceId !== undefined && !runnerSupportsWorkspace(entry.connection, workspaceId))
      )
        return yield* runnerFailure(runnerId, "function_unavailable");
      return entry.connection;
    });
  const disconnect = (runnerId: string) => {
    const previous = links.get(runnerId);
    links.delete(runnerId);
    if (previous) {
      previous.connection.close();
      Deferred.doneUnsafe(previous.recovery, Effect.void);
    }
  };
  const attach = (
    connection: RunnerConnection,
    metadata: { appVersion: string; platform: string | null },
  ) =>
    Effect.gen(function* () {
      const { authority } = connection;
      const { runnerId } = authority;
      if (connection.link.runner.runnerId !== runnerId)
        return yield* runnerFailure(runnerId, "runner_mismatch");
      yield* store.describe(authority, metadata);
      disconnect(runnerId);
      links.set(runnerId, {
        connection,
        status: "recovering",
        recovery: Deferred.makeUnsafe(),
        eventWorkspaces: new Set(),
      });
      yield* changed(runnerId);
    });
  const detached = (connection: RunnerConnection) =>
    Effect.gen(function* () {
      const entry = entryOf(connection);
      if (!entry) return;
      links.delete(connection.authority.runnerId);
      Deferred.doneUnsafe(entry.recovery, Effect.void);
      yield* publishList();
    });
  const setStatus = (connection: RunnerConnection, status: Entry["status"], reason?: string) =>
    Effect.gen(function* () {
      const entry = entryOf(connection);
      if (!entry || entry.reason !== undefined) return;
      entry.status = status;
      if (reason !== undefined) {
        entry.reason = reason;
        faults.set(connection.authority.runnerId, reason);
      } else if (status === "online") faults.delete(connection.authority.runnerId);
      Deferred.doneUnsafe(entry.recovery, Effect.void);
      yield* publishList();
    });
  const refresh = (runnerId: string) =>
    Effect.gen(function* () {
      const entry = links.get(runnerId);
      if (entry) {
        const result = yield* Effect.result(store.authorize(entry.connection.authority));
        if (result._tag === "Failure" && entryOf(entry.connection)) disconnect(runnerId);
      }
      yield* publishList();
    });
  const api: Omit<RunnerManagementPort, "previewForget" | "forget"> = {
    list,
    rename: (runnerId, name) =>
      Effect.gen(function* () {
        yield* store.rename(runnerId, name);
        const snapshot = yield* changed(runnerId);
        const row = snapshot.runners.find((item) => item.runnerId === runnerId);
        if (!row) return yield* runnerFailure(runnerId, "runner_unknown");
        return row;
      }),
    revoke: (runnerId) =>
      Effect.gen(function* () {
        yield* store.revoke(runnerId);
        disconnect(runnerId);
        yield* changed(runnerId);
      }),
    listTokens: store.listTokens,
    // The registry revision tells open setup dialogs to read the non-secret token list.
    issueToken: (target) =>
      Effect.suspend(() =>
        serverUrl !== null
          ? store.issueToken(serverUrl, target).pipe(Effect.tap(() => publishList()))
          : Effect.fail(
              new HostValidationError({
                field: "serverUrl",
                message: "Turn on remote control to create a runner registration token.",
              }),
            ),
      ),
    revokeToken: (tokenId) => store.revokeToken(tokenId).pipe(Effect.tap(() => publishList())),
    redeem: (token, registration) =>
      Effect.gen(function* () {
        if (serverUrl === null || registration.serverId !== serverId)
          return yield* new HostValidationError({
            field: "serverId",
            message: "Check the server address and identity before registering.",
          });
        const result = yield* store.redeem(token, registration);
        yield* changed(result.runnerId);
        return result;
      }),
  };
  const registry: RunnerRegistryPort = {
    list,
    listBindings: store.listBindings,
    resolve,
    check,
    checkEvent,
    isCurrent,
  };
  const setEndpoint = (next: string | null) => {
    serverUrl = next;
  };
  const committed = (runnerId: string, cursor: number) =>
    links.get(runnerId)?.connection.advanceCommitted?.(cursor);
  return {
    registry,
    api,
    awaitOnline,
    awaitRecovery,
    committed,
    subscribe,
    setEndpoint,
    attach,
    detached,
    setStatus,
    refresh,
    publishBindings: () =>
      Effect.suspend(() => {
        // A running check keeps the previous set, so it cannot restore a removed binding.
        for (const entry of links.values()) entry.eventWorkspaces = new Set();
        return publishList(true);
      }),
    close: () => {
      for (const id of links.keys()) disconnect(id);
    },
  };
};
export type RunnerRegistry = ReturnType<typeof createRunnerRegistry>;
