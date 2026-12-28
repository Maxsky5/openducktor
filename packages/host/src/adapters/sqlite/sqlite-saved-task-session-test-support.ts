import type { AgentSessionLiveRef, RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { BUILTIN_TASK_ASSIGNMENT } from "../../application/tasks/task-workflows";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import type { SqliteTaskStoreTestHarness } from "./sqlite-task-store-test-support";

/** A task with one saved session of `runtimeKind`, and the live ref of that session. */
export const createSavedTaskSession = async (
  { store, workspaceId }: SqliteTaskStoreTestHarness,
  runtimeKind: RuntimeKind,
) => {
  const task = await Effect.runPromise(
    store.createTask({
      workspaceId,
      status: "open",
      workflow: BUILTIN_TASK_ASSIGNMENT,
      task: { title: "Facts", issueType: "task", priority: 2 },
    }),
  );
  const session = createAgentSessionRecord({
    runnerId: TEST_RUNNER_ID,
    runtimeKind,
    startedAt: new Date(1_000).toISOString(),
    lastActivityAt: 2_000,
  });
  await Effect.runPromise(
    store.upsertAgentSession({
      workspaceId,
      ownershipScope: workspaceSessionOwnership({ workspaceId }),
      taskId: task.id,
      session,
    }),
  );
  const ref: AgentSessionLiveRef = {
    runnerId: TEST_RUNNER_ID,
    workspaceId,
    runtimeKind,
    workingDirectory: session.workingDirectory,
    externalSessionId: session.externalSessionId,
  };
  return { task, ref };
};
