import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  type RunnerSummary,
} from "@openducktor/contracts";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { readRuntimeProfileReadiness } from "../../lib/runtime-readiness";
import { runnerQueryKeys } from "../../queries/runner-keys";
import { useHostRuntimeStatusContext } from "../../sessions/session-contexts";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createRuntimeDefinitionsContextValue } from "../../test-support/runtime-hook-harness";
import { TEST_RUNNER_ID, testTwoRunnerWorkspace } from "../../test-support/runner-fixture";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { RuntimeDefinitionsContext, useRuntimeAvailabilityContext } from "../app-state-contexts";
import { HostRuntimeStatusProvider } from "./host-runtime-status-provider";

test("a runner change shows that runner's runtimes and drops the status of a replaced process", async () => {
  const { list, remote } = testTwoRunnerWorkspace();
  const replacement = Promise.withResolvers<void>();
  let replaced = false;
  const connection = createTestClientConnection({
    client: {
      runtimeStatus: async (runnerId) => {
        if (replaced) await replacement.promise;
        const kind = runnerId === TEST_RUNNER_ID ? "codex" : "claude";
        return {
          hostInstanceId: list.hostInstanceId,
          revision: 1,
          runtimes: [createHostRuntimeStatusFixture({ kind })],
          mcpBridge: createHostMcpBridgeStatusFixture(),
        };
      },
    },
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <HostRuntimeStatusProvider>{children}</HostRuntimeStatusProvider>
    </ClientConnectionProvider>
  );
  const harness = createHookHarness(() => useHostRuntimeStatusContext(), undefined, { wrapper });
  const kinds = () => Object.keys(harness.getLatest().statusByKind);
  try {
    await harness.mount();
    await harness.waitFor((status) => status.isCurrent);
    expect(kinds()).toEqual(["codex"]);
    await harness.run(() => connection.runnerSelection.select(null, remote.runnerId));
    await harness.waitFor((status) => status.isCurrent);
    expect(kinds()).toEqual(["claude"]);

    replaced = true;
    await harness.run(() => {
      connection.queryClient.setQueryData(runnerQueryKeys.list, {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.map((row) =>
          row.runnerId === remote.runnerId ? { ...row, instanceId: "restarted" } : row,
        ),
      });
    });
    await harness.waitFor((status) => !status.isCurrent);
    await harness.run(() => replacement.resolve());
    await harness.waitFor((status) => status.isCurrent);
    expect(kinds()).toEqual(["claude"]);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("an offline runner keeps its last runtimes and is not current", async () => {
  const { list, remote } = testTwoRunnerWorkspace();
  const connection = createTestClientConnection({
    client: {
      runtimeStatus: async () => ({
        hostInstanceId: "runner-1",
        runtimes: [createHostRuntimeStatusFixture({ kind: "claude" })],
        mcpBridge: createHostMcpBridgeStatusFixture(),
      }),
    },
  });
  const { queryClient } = connection;
  queryClient.setQueryData(runnerQueryKeys.list, list);
  const definitions = createRuntimeDefinitionsContextValue({
    runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <HostRuntimeStatusProvider>
        <RuntimeDefinitionsContext value={definitions}>{children}</RuntimeDefinitionsContext>
      </HostRuntimeStatusProvider>
    </ClientConnectionProvider>
  );
  const harness = createHookHarness(
    () => ({
      status: useHostRuntimeStatusContext(remote.runnerId),
      kinds: useRuntimeAvailabilityContext(remote.runnerId).availableRuntimeDefinitions.map(
        ({ kind }) => kind,
      ),
    }),
    undefined,
    { wrapper },
  );
  try {
    await harness.mount();
    await harness.waitFor(({ status }) => status.isCurrent);
    await harness.run(() => {
      queryClient.setQueryData(runnerQueryKeys.list, {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.map((row): RunnerSummary =>
          row.runnerId === remote.runnerId ? { ...row, status: "offline", instanceId: null } : row,
        ),
      });
    });
    await harness.waitFor(({ status }) => !status.isCurrent);
    const { status, kinds } = harness.getLatest();
    expect(kinds).toEqual(["claude"]);
    expect(status.profilesById).toMatchObject({ claude: { name: "Claude" } });
    expect(status.readError).toContain("offline");
    expect(readRuntimeProfileReadiness(status, CLAUDE_RUNTIME_DESCRIPTOR).state).toBe("blocked");
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});
