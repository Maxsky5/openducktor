import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import "../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren, ReactElement } from "react";
import { HostRuntimeStatusContext } from "../sessions/session-contexts";
import { createHookHarness } from "../test-support/react-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import type { HostRuntimeStatusContextValue } from "../types/session-slices";
import { useAgentAssetSnapshots } from "./agent-asset-queries";
import { NO_NATIVE_FIELDS } from "../test-support/agent-asset-fixtures";

const userScope = { runnerId: TEST_RUNNER_ID, workspace: null };

const statusOf = (): HostRuntimeStatusContextValue =>
  createHostRuntimeStatusContextValue({
    statusByKind: {
      claude: createHostRuntimeStatusFixture({ kind: "claude" }),
      codex: createHostRuntimeStatusFixture({ kind: "codex" }),
      opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
      antigravity: createHostRuntimeStatusFixture({ kind: "antigravity", state: "disabled" }),
    },
  });

test("a runtime status event or a status check keeps the loaded snapshots", async () => {
  const connection = createTestClientConnection({
    client: {
      agentAssetsList: mock(async ({ runtimeKind }) => ({
        runtimeKind,
        definitions: [],
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [],
      })),
      agentAssetsMcpConnections: mock(async ({ runtimeKind }) => ({ runtimeKind, servers: [] })),
    },
  });
  let runtimeStatus = statusOf();
  function Wrapper({ children }: PropsWithChildren): ReactElement {
    return (
      <QueryClientProvider client={connection.queryClient}>
        <HostRuntimeStatusContext value={runtimeStatus}>{children}</HostRuntimeStatusContext>
      </QueryClientProvider>
    );
  }
  const harness = createHookHarness(useAgentAssetSnapshots, userScope, { wrapper: Wrapper });
  try {
    await harness.mount();
    await harness.waitFor(
      (snapshots) => snapshots.every((snapshot) => snapshot.connections !== null),
      2000,
    );
    const before = harness.getLatest();
    expect(before.map((snapshot) => snapshot.runtimeKind)).toEqual(["claude", "codex", "opencode"]);

    runtimeStatus = statusOf();
    await harness.update(userScope);

    expect(harness.getLatest()).toBe(before);

    runtimeStatus = { ...statusOf(), isCurrent: false };
    await harness.update(userScope);
    expect(harness.getLatest()).toBe(before);
  } finally {
    await harness.unmount();
    connection.queryClient.clear();
  }
});
