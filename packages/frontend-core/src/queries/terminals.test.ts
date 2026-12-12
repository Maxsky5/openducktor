import { expect, test } from "bun:test";
import type { TerminalListResponse } from "@openducktor/contracts";
import { skipToken } from "@tanstack/react-query";
import { terminalListByFilterQueryOptions, terminalQueryKeys } from "./terminals";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

test("a terminal read with no owner cannot fetch a broad list", () => {
  const options = terminalListByFilterQueryOptions({ runnerId: TEST_RUNNER_ID, filter: null });

  expect([...options.queryKey]).toEqual([...terminalQueryKeys.skipped]);
  expect(options.queryFn).toBe(skipToken);
});

test.each(["host", "replacement-host"])(
  "a held %s refresh applies metadata and removals",
  async (hostInstanceId) => {
    const response = Promise.withResolvers<TerminalListResponse>();
    const connection = createTestClientConnection({
      client: { terminalList: () => response.promise },
      scheduleTask: () => () => {},
    });
    const filter = { kind: "task" as const, workspaceId: "workspace", taskId: "task" };
    const options = terminalListByFilterQueryOptions({ runnerId: TEST_RUNNER_ID, filter });
    const terminal = {
      terminalId: "action-terminal",
      label: "Install dependencies",
      context: { workspaceId: "workspace", taskId: "task" },
      initialWorkingDir: "/repo",
      createdAt: "2026-10-27T12:00:00.000Z",
      lifecycle: "running" as const,
      exit: null,
      startedBy: "host" as const,
    };
    connection.queryClient.setQueryData(options.queryKey, {
      hostInstanceId: "host",
      revision: 1,
      terminals: [terminal, { ...terminal, terminalId: "removed" }],
    });
    const read = connection.queryClient.fetchQuery(options);
    try {
      response.resolve({
        hostInstanceId,
        revision: 2,
        terminals: [
          {
            ...terminal,
            label: "Renamed action",
            lifecycle: "exited",
            exit: {
              exitCode: 0,
              signal: null,
              finalSequence: 12,
              exitedAt: "2026-10-27T12:01:00.000Z",
            },
          },
        ],
      });
      await read;
      const cached = connection.queryClient.getQueryData<TerminalListResponse>(options.queryKey);
      expect(cached?.hostInstanceId).toBe(hostInstanceId);
      expect(cached?.terminals).toHaveLength(1);
      expect(cached?.terminals[0]).toMatchObject({
        label: "Renamed action",
        lifecycle: "exited",
        exit: { exitCode: 0, finalSequence: 12 },
      });
    } finally {
      response.resolve({ hostInstanceId, revision: 1, terminals: [] });
      await read;
      await connection.dispose();
    }
  },
);
