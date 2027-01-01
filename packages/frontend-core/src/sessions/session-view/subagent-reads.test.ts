import { afterEach, expect, test } from "bun:test";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { onlineManager } from "@tanstack/react-query";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { createSubagentReads } from "./subagent-reads";

const session = (externalSessionId: string): AgentSessionTranscriptTarget => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId,
  sessionScope: { kind: "repository", workspaceId: "workspace" },
});

const sessions = Array.from({ length: 10 }, (_value, index) => session(`session-${index}`));

/** Lets the query cache deliver its results. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const createReads = () => {
  const { queryClient } = createTestClientConnection({
    client: { workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture() },
  });
  const calls: string[] = [];
  const open = new Map<string, PromiseWithResolvers<AgentSessionHistoryMessage[]>>();
  const versions = new Map<string, number>();
  const reads = createSubagentReads({
    queryClient,
    workspaceId: "workspace",
    transcriptVersion: ({ externalSessionId }) => versions.get(externalSessionId) ?? 0,
    readSubagentHistory: ({ externalSessionId }) => {
      calls.push(externalSessionId);
      const answer = Promise.withResolvers<AgentSessionHistoryMessage[]>();
      open.set(externalSessionId, answer);
      return answer.promise;
    },
  });
  const settleOpen = async (
    end: (answer: PromiseWithResolvers<AgentSessionHistoryMessage[]>) => void,
  ) => {
    const answers = [...open.values()];
    open.clear();
    for (const answer of answers) end(answer);
    await settle();
  };
  const finishOpen = () => settleOpen((answer) => answer.resolve([]));
  const failOpen = () => settleOpen((answer) => answer.reject(new Error("Codex is offline.")));
  return { queryClient, reads, calls, versions, finishOpen, failOpen };
};

afterEach(() => onlineManager.setOnline(true));

test("reads the followed sessions in order, four at a time", async () => {
  const { reads, calls, finishOpen } = createReads();
  reads.follow(sessions);
  await settle();
  expect(calls).toEqual(sessions.slice(0, 4).map((item) => item.externalSessionId));
  await finishOpen();
  await finishOpen();
  await finishOpen();
  expect(calls).toEqual(sessions.map((item) => item.externalSessionId));
  reads.follow([]);
});

test("keeps the limit when many sessions read again, and keeps their messages", async () => {
  const { reads, calls, finishOpen } = createReads();
  reads.follow(sessions);
  await settle();
  for (let round = 0; round < 3; round += 1) await finishOpen();
  calls.length = 0;
  for (const item of sessions) reads.retry(item)();
  await settle();
  expect(calls).toHaveLength(4);
  expect(sessions.every((item) => reads.state(item)?.data !== undefined)).toBe(true);
  for (let round = 0; round < 3; round += 1) await finishOpen();
  expect(calls).toHaveLength(10);
  reads.follow([]);
});

test("reads a session once more when it asks again during its read", async () => {
  const { reads, calls, finishOpen } = createReads();
  const [first] = sessions;
  reads.follow([first!]);
  await settle();
  reads.retry(first!)();
  await settle();
  expect(calls).toHaveLength(1);
  await finishOpen();
  expect(calls).toHaveLength(2);
  await finishOpen();
  expect(calls).toHaveLength(2);
  reads.follow([]);
});

test("starts four reads, not all, when the connection comes back", async () => {
  const { queryClient, reads, calls } = createReads();
  // A mounted client continues its paused reads when it comes online.
  queryClient.mount();
  onlineManager.setOnline(false);
  reads.follow(sessions);
  await settle();
  expect(calls).toEqual([]);
  onlineManager.setOnline(true);
  await settle();
  expect(calls).toHaveLength(4);
  reads.follow([]);
  queryClient.unmount();
});

test("reports new messages, not the start of a read", async () => {
  const { reads, finishOpen } = createReads();
  let changes = 0;
  reads.subscribe(() => {
    changes += 1;
  });
  reads.follow([sessions[0]!]);
  await settle();
  expect(changes).toBe(0);
  await finishOpen();
  expect(changes).toBe(1);
  reads.follow([]);
});

test("reads again, four at a time, after a reconnect invalidates the reads", async () => {
  const { queryClient, reads, calls, finishOpen } = createReads();
  reads.follow(sessions);
  await settle();
  for (let round = 0; round < 3; round += 1) await finishOpen();
  calls.length = 0;
  await queryClient.invalidateQueries({ refetchType: "none" });
  await settle();
  expect(calls).toHaveLength(4);
  for (let round = 0; round < 3; round += 1) await finishOpen();
  expect(calls).toHaveLength(10);
  reads.follow([]);
});

test("reads again when a tree opens after a reconnect, and not without one", async () => {
  const { queryClient, reads, calls, finishOpen } = createReads();
  const [first] = sessions;
  const openTree = async () => {
    reads.follow([first!]);
    await settle();
    await finishOpen();
    reads.follow([]);
  };
  await openTree();
  await openTree();
  expect(calls).toHaveLength(1);
  await queryClient.invalidateQueries({ refetchType: "none" });
  await settle();
  expect(calls).toHaveLength(1);
  await openTree();
  expect(calls).toHaveLength(2);
});

test.each([
  { name: "a session that stayed idle", wasLive: false, version: 0, reads: 0 },
  { name: "a session that ran and ended meanwhile", wasLive: false, version: 1, reads: 1 },
  { name: "a session that was live and ended meanwhile", wasLive: true, version: 0, reads: 1 },
])("reads $name $reads times when a tree follows it again", async (item) => {
  const { reads, calls, versions, finishOpen } = createReads();
  const [first] = sessions;
  reads.follow([first!], item.wasLive ? [first!] : []);
  await settle();
  await finishOpen();
  reads.follow([]);
  versions.set(first!.externalSessionId, item.version);
  calls.length = 0;
  reads.follow([first!]);
  await settle();
  await finishOpen();
  // The next report of the same state starts no other read.
  reads.follow([first!]);
  await settle();
  expect(calls).toHaveLength(item.reads);
  reads.follow([]);
});

test("keeps a read that still waited for its turn when the tree closed", async () => {
  const { reads, calls, versions, finishOpen } = createReads();
  const five = sessions.slice(0, 5);
  reads.follow(five);
  await settle();
  for (let round = 0; round < 2; round += 1) await finishOpen();
  reads.follow([]);
  for (const { externalSessionId } of five) versions.set(externalSessionId, 1);
  calls.length = 0;
  // Four sessions read at a time, so the fifth still waits when the tree closes.
  reads.follow(five);
  await settle();
  reads.follow([]);
  await finishOpen();
  reads.follow(five);
  await settle();
  await finishOpen();
  expect(calls).toEqual(five.map((item) => item.externalSessionId));
  reads.follow([]);
});

test("keeps a failed read until the user retries", async () => {
  const { queryClient, reads, calls, failOpen, finishOpen } = createReads();
  const [first] = sessions;
  reads.follow([first!]);
  await settle();
  await finishOpen();
  reads.retry(first!)();
  await settle();
  await failOpen();
  await queryClient.invalidateQueries({ refetchType: "none" });
  await settle();
  expect(calls).toHaveLength(2);
  expect(reads.state(first!)?.error?.message).toBe("Codex is offline.");
  reads.retry(first!)();
  await settle();
  expect(calls).toHaveLength(3);
  await finishOpen();
  expect(reads.state(first!)?.error).toBeNull();
  reads.follow([]);
});
