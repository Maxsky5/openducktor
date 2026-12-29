import { describe, expect, jest, mock, test } from "bun:test";
import type { AppPlatform, SystemOpenInToolInfo } from "@openducktor/contracts";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import {
  openInToolsQueryOptions,
  platformQueryOptions,
  refreshOpenInToolsFromQuery,
} from "./system";

describe("system queries", () => {
  const otherRunner = crypto.randomUUID();

  test("remembers each runner's platform across visits", async () => {
    const systemGetPlatform = mock(async (id: string): Promise<AppPlatform> =>
      id === TEST_RUNNER_ID ? "darwin" : "linux",
    );
    const connection = createTestClientConnection({ client: { systemGetPlatform } });
    const read = (id: string) => connection.queryClient.fetchQuery(platformQueryOptions(id));

    jest.useFakeTimers();
    try {
      expect(await read(TEST_RUNNER_ID)).toBe("darwin");
      expect(await read(otherRunner)).toBe("linux");
      jest.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(await read(TEST_RUNNER_ID)).toBe("darwin");
      expect(systemGetPlatform).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
      await connection.dispose();
    }
  });

  test("refreshing Open In tools updates only the selected runner's cached list", async () => {
    const connection = createTestClientConnection({
      client: {
        systemListOpenInTools: async (id, forceRefresh): Promise<SystemOpenInToolInfo[]> => [
          { toolId: id === otherRunner ? "explorer" : forceRefresh ? "zed" : "finder" },
        ],
      },
    });
    const { queryClient } = connection;
    const tools = (id: string) => queryClient.fetchQuery(openInToolsQueryOptions(id));
    try {
      expect(await tools(TEST_RUNNER_ID)).toEqual([{ toolId: "finder" }]);
      expect(await tools(otherRunner)).toEqual([{ toolId: "explorer" }]);
      await refreshOpenInToolsFromQuery(queryClient, TEST_RUNNER_ID);
      expect(await tools(TEST_RUNNER_ID)).toEqual([{ toolId: "zed" }]);
      expect(await tools(otherRunner)).toEqual([{ toolId: "explorer" }]);
    } finally {
      await connection.dispose();
    }
  });
});
