import { expect, mock, test } from "bun:test";
import type { UsageSource } from "@openducktor/contracts";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { useUsageScope } from "./use-usage-scope";

test("usage filters read each machine once and keep healthy sources when one read fails", async () => {
  const list = testRunnersList();
  const local = list.runners[0]!;
  const remote = {
    ...local,
    kind: "remote" as const,
    runnerId: crypto.randomUUID(),
    displayName: "Studio",
  };
  list.runners.push(remote, {
    ...remote,
    runnerId: crypto.randomUUID(),
    displayName: "Laptop",
    status: "offline",
    instanceId: null,
  });
  let failing = true;
  const usageSourcesList = mock(async (id: string): Promise<UsageSource[]> => {
    if (failing && id === remote.runnerId) throw new Error("Cannot read profiles");
    const profile = id === local.runnerId && !failing ? "Personal" : "Work";
    return [{ id: "shared", runtimeKind: "codex", runtimeProfileNames: [profile] }];
  });
  const connection = createTestClientConnection({
    client: { runnersList: async () => list, usageSourcesList },
  });
  const view = renderHook(useUsageScope, {
    wrapper: ({ children }) => (
      <QueryProvider connection={connection}>
        <RuntimeDefinitionsContext.Provider value={createRuntimeDefinitionsContextValue({})}>
          {children}
        </RuntimeDefinitionsContext.Provider>
      </QueryProvider>
    ),
  });
  const unmount = restoreAfterTestBody(view.unmount);
  const expectedRunners = [local.runnerId, remote.runnerId].sort();
  const requestedRunners = () => usageSourcesList.mock.calls.map(([id]) => id).sort();
  try {
    await waitFor(() => expect(view.result.current.hasRuntimeSettingsSnapshot).toBe(true));
    expect(requestedRunners()).toEqual(expectedRunners);
    expect(view.result.current.runtimes).toEqual(["codex"]);
    expect(view.result.current.filterErrors).toEqual(["Studio · Cannot read profiles"]);
    expect(view.result.current.sources?.map((row) => row.id)).toEqual([local.runnerId + ":shared"]);
    usageSourcesList.mockClear();
    failing = false;
    await act(async () => {
      await view.result.current.refreshRuntimeSettings();
    });
    await waitFor(() => expect(view.result.current.filterErrors).toEqual([]));
    expect(view.result.current.sources).toMatchObject([
      { id: local.runnerId + ":shared", runtimeProfileNames: ["This computer · Personal"] },
      { id: remote.runnerId + ":shared", runtimeProfileNames: ["Studio · Work"] },
    ]);
    expect(requestedRunners()).toEqual(expectedRunners);
  } finally {
    unmount();
    await connection.dispose();
  }
});
