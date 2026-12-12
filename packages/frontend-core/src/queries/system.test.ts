import { describe, expect, mock, test } from "bun:test";
import type { SystemOpenInToolInfo } from "@openducktor/contracts";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  openInToolsQueryOptions,
  platformQueryOptions,
  refreshOpenInToolsFromQuery,
  systemQueryKeys,
} from "./system";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

describe("system queries", () => {
  test("uses a global query key for Open In tool discovery", () => {
    expect(systemQueryKeys.openInTools()).toEqual(["system", "open-in-tools"]);
    expect(systemQueryKeys.platform()).toEqual(["system", "platform"]);
  });

  test("loads the process platform with a process-lifetime cache", async () => {
    const systemGetPlatform = mock(async () => "darwin" as const);
    const { queryClient } = createTestClientConnection({ client: { systemGetPlatform } });
    const queryOptions = platformQueryOptions();

    expect(queryOptions.gcTime).toBe(Number.POSITIVE_INFINITY);
    expect(queryOptions.staleTime).toBe(Number.POSITIVE_INFINITY);
    await expect(queryClient.fetchQuery(queryOptions)).resolves.toBe("darwin");
    await expect(queryClient.fetchQuery(queryOptions)).resolves.toBe("darwin");

    expect(systemGetPlatform).toHaveBeenCalledTimes(1);
    expect(systemGetPlatform).toHaveBeenCalledWith(TEST_RUNNER_ID);
    queryClient.clear();
  });

  test("refreshOpenInToolsFromQuery bypasses the cached discovery result", async () => {
    const systemListOpenInTools = mock(
      async (_runnerId: string, forceRefresh = false) =>
        [
          {
            toolId: forceRefresh ? "zed" : "finder",
            iconDataUrl: null,
          },
        ] satisfies Array<SystemOpenInToolInfo>,
    );
    const { queryClient } = createTestClientConnection({ client: { systemListOpenInTools } });

    const [first, refreshed] = await Promise.all([
      queryClient.fetchQuery(openInToolsQueryOptions()),
      refreshOpenInToolsFromQuery(queryClient),
    ]);

    expect(first[0]?.toolId).toBe("finder");
    expect(refreshed[0]?.toolId).toBe("zed");
    expect(systemListOpenInTools).toHaveBeenNthCalledWith(1, TEST_RUNNER_ID);
    expect(systemListOpenInTools).toHaveBeenNthCalledWith(2, TEST_RUNNER_ID, true);
    queryClient.clear();
  });
});
