import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { agentSessionListQueryOptions } from "@openducktor/frontend-core/queries/agent-sessions";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { subscribeSessionMove } from "./session-move";

const workspaceId = "workspace";
const source = {
  runnerId: TEST_RUNNER_ID,
  workingDirectory: "/source",
  externalSessionId: "native",
  runtimeKind: "opencode",
} as const;
const target = {
  ...source,
  runnerId: "00000000-0000-4000-8000-000000000002",
  workingDirectory: "/target",
};

test("a task view follows only its own session when several sessions move together", () => {
  const client = new QueryClient();
  const moves: AgentSessionIdentity[] = [];
  const task = { kind: "task", taskId: "task", role: "build" } as const;
  const key = (taskId: string) => agentSessionListQueryOptions({ workspaceId }, taskId).queryKey;
  const record = {
    ...target,
    role: task.role,
    selectedModel: null,
    startedAt: "2026-06-10T10:00:00.000Z",
  };
  const stop = subscribeSessionMove(client, workspaceId, source, task, (next) => moves.push(next));
  client.setQueryData(key("other"), [record]);
  client.setQueryData(key(task.taskId), [{ ...record, ...source }]);
  expect(moves).toEqual([]);
  client.setQueryData(key(task.taskId), [{ ...record, externalSessionId: "another" }, record]);
  expect(moves).toMatchObject([target]);
  stop();
  client.clear();
});

test("a saved chat follows its record ID and changes both runner and folder", () => {
  const client = new QueryClient();
  const moves: AgentSessionIdentity[] = [];
  const record = workspaceSessionRecord("chat", source);
  const moved = {
    ...record,
    runnerId: target.runnerId,
    executionTarget: { ...record.executionTarget, workingDirectory: target.workingDirectory },
  };
  const key = workspaceSessionListQueryOptions(workspaceId).queryKey;
  const stop = subscribeSessionMove(client, workspaceId, source, { kind: "chat", record }, (next) =>
    moves.push(next),
  );
  client.setQueryData(key, [{ ...moved, id: "unrelated" }]);
  expect(moves).toEqual([]);
  client.setQueryData(key, [moved]);
  expect(moves).toEqual([target]);
  stop();
  client.clear();
});
