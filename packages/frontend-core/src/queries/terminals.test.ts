import {
  TERMINAL_PROTOCOL_VERSION as version,
  type TerminalListMessage,
  type TerminalListResponse,
} from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { skipToken } from "@tanstack/react-query";
import {
  terminalListByFilterQueryOptions,
  terminalQueryKeys,
  watchTerminalList,
} from "./terminals";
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

test("a late removal from a replaced runner process cannot close its successor's tab", async () => {
  const connection = createTestClientConnection();
  const client = connection.queryClient;
  const filter = { kind: "all" } as const;
  const key = terminalQueryKeys.list(TEST_RUNNER_ID, filter);
  const removed: string[] = [];
  let send: (message: TerminalListMessage) => void;
  const stop = watchTerminalList(
    client,
    {
      subscribeList(_id, _filter, listener) {
        send = (message) => listener(message, new Uint8Array());
        return () => {};
      },
    },
    TEST_RUNNER_ID,
    filter,
    (id) => removed.push(id),
  );
  try {
    const subscriptionId = "watch";
    send!({
      version,
      subscriptionId,
      type: "list_snapshot_start",
      hostInstanceId: "old",
      revision: 50,
    });
    send!({ version, subscriptionId, type: "list_snapshot_end" });
    const replacement = { hostInstanceId: "new", revision: 0, terminals: [] };
    client.setQueryData(key, replacement);
    send!({
      version,
      subscriptionId,
      type: "list_removed",
      runnerId: TEST_RUNNER_ID,
      terminalId: "same-id",
      revision: 51,
    });
    expect(client.getQueryData(key)).toEqual(replacement);
    expect(removed).toEqual([]);
  } finally {
    stop();
    await connection.dispose();
  }
});
