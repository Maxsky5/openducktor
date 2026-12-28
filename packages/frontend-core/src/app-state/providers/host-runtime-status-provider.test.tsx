import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { runnerQueryKeys } from "../../queries/runner-keys";
import { useHostRuntimeStatusContext } from "../../sessions/session-contexts";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { TEST_RUNNER_ID, testTwoRunnerWorkspace } from "../../test-support/runner-fixture";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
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
