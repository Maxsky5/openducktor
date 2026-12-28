import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createHostRuntimeStatusOwner } from "@openducktor/frontend-core/runtime/host-runtime-status-owner";
import {
  hostRuntimeStatusQueryOptions,
  hostRuntimeStatusQueryKeys,
} from "@openducktor/frontend-core/queries/host-runtime-status";
import { createHostMcpBridgeStatusFixture } from "../../frontend/src/test-utils/shared-test-fixtures";
import { connectionStreamWarningEvent } from "@openducktor/frontend-core/recovery/connection-control-events";
import type { RuntimeChangeListener } from "@openducktor/frontend-core/connection/host-connection";
import type { HostRuntimeSnapshot } from "@openducktor/contracts";
import { synchronizeConnectionState } from "@openducktor/frontend-core/recovery/state-recovery";
import { remoteAccessStateQueryOptions } from "@openducktor/frontend-core/queries/remote-access";
import { resourceSourceQueryOptions } from "../../frontend/src/state/queries/resource-sources";

test.each(["resource", "shell"])(
  "a %s failure does not fail remote work recovery",
  async (kind) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let reads = 0;
    const failed = Promise.withResolvers<void>();
    const read = async () => {
      reads += 1;
      throw new Error("The independent read failed.");
    };
    const onResult = (result: { isError: boolean }) => {
      if (result.isError) failed.resolve();
    };
    const stop =
      kind === "resource"
        ? new QueryObserver(
            client,
            resourceSourceQueryOptions(["missing-image"], 1, read),
          ).subscribe(onResult)
        : new QueryObserver(client, {
            ...remoteAccessStateQueryOptions(undefined),
            queryFn: read,
          }).subscribe(onResult);
    try {
      await failed.promise;
      await synchronizeConnectionState(client, [], true, {
        hostChanged: false,
        missedEventNames: [],
      });
      const [query] = client.getQueryCache().getAll();
      expect(query?.state.error?.message).toBe("The independent read failed.");
      expect(reads).toBe(1);
    } finally {
      stop();
      client.clear();
    }
  },
);

test.each(["success", "failure", "superseded"])(
  "runtime baseline recovery participates in the connection barrier (%s)",
  async (result) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let listener!: RuntimeChangeListener;
    let reads = 0;
    const started = Promise.withResolvers<void>();
    const replacement = Promise.withResolvers<HostRuntimeSnapshot>();
    const supersedingStarted = Promise.withResolvers<void>();
    const superseding = Promise.withResolvers<HostRuntimeSnapshot>();
    const snapshot = (hostInstanceId: string): HostRuntimeSnapshot => ({
      hostInstanceId,
      runtimes: [],
      mcpBridge: createHostMcpBridgeStatusFixture(),
    });
    const runtimeStatus = async () => {
      reads += 1;
      if (reads === 1) return snapshot("old");
      if (reads === 3) {
        supersedingStarted.resolve();
        return superseding.promise;
      }
      started.resolve();
      return replacement.promise;
    };
    const owner = createHostRuntimeStatusOwner({
      runnerId: TEST_RUNNER_ID,
      queryClient,
      ports: {
        runtimeStatus,
        subscribeRuntimeChanges: async (next) => {
          listener = next;
          return () => {};
        },
      },
    });
    const observer = new QueryObserver(queryClient, {
      ...hostRuntimeStatusQueryOptions(TEST_RUNNER_ID, runtimeStatus),
      enabled: false,
    });
    const stopObserver = observer.subscribe(() => {});
    const baseline = Promise.withResolvers<void>();
    const stopConnection = owner.subscribeConnection(() => {
      if (owner.getConnection().hasBaseline) baseline.resolve();
    });
    try {
      owner.start();
      await baseline.promise;
      listener(connectionStreamWarningEvent("Disconnected"));
      let settled = false;
      const recovery = synchronizeConnectionState(queryClient, [listener], true, {
        hostChanged: false,
        missedEventNames: [],
      });
      const outcome = recovery.then(
        () => {
          settled = true;
          return null;
        },
        (cause: unknown) => {
          settled = true;
          return cause;
        },
      );
      await started.promise;
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(owner.getConnection().hasBaseline).toBe(false);
      expect(
        queryClient.getQueryData<HostRuntimeSnapshot>(
          hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
        )?.hostInstanceId,
      ).toBe("old");
      if (result === "superseded") {
        listener({
          type: "mcp_bridge_changed",
          hostInstanceId: "new",
          status: createHostMcpBridgeStatusFixture(),
        });
        await supersedingStarted.promise;
        await Bun.sleep(0);
        expect(settled).toBe(false);
        expect(owner.getConnection().hasBaseline).toBe(false);
        superseding.resolve(snapshot("new"));
      } else if (result === "failure") {
        replacement.reject(new Error("New host runtime baseline failed."));
      } else replacement.resolve(snapshot("new"));
      const cause = await outcome;
      if (result === "failure") {
        expect(cause).toBeInstanceOf(Error);
        expect(cause instanceof Error && cause.message).toContain(
          "New host runtime baseline failed.",
        );
        expect(owner.getConnection().hasBaseline).toBe(false);
      } else {
        expect(cause).toBeNull();
        expect(owner.getConnection().hasBaseline).toBe(true);
        expect(
          queryClient.getQueryData<HostRuntimeSnapshot>(
            hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
          )?.hostInstanceId,
        ).toBe("new");
      }
    } finally {
      owner.stop();
      stopObserver();
      stopConnection();
      queryClient.clear();
    }
  },
);
