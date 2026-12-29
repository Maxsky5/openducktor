import { HostInvokeError } from "@openducktor/host-client";
import {
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "../test-support/runner-fixture";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";

import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { describe, expect, mock, test } from "bun:test";
import type { TaskStreamFrame } from "../connection/host-connection";
import { type RepoTaskData, taskQueryKeys } from "../queries/tasks";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { createTaskCardFixture, toWireTaskCard } from "../test-support/shared-test-fixtures";
import { createHostTaskStreamController } from "./host-task-stream-controller";

const flush = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

describe("createHostTaskStreamController", () => {
  test("a snapshot skips the cached checkout of a removed runner", async () => {
    const { list, remote, checkouts } = testTwoRunnerWorkspace();
    const refreshed: string[] = [];
    let emit: (frame: TaskStreamFrame) => void = () => {
      throw new Error("The task stream is not open.");
    };
    const host = createTestHostConnection({
      client: {
        tasksList: async () => [],
        agentSessionLiveRefresh: async ({ runnerId }) => {
          refreshed.push(runnerId);
          if (runnerId === remote.runnerId)
            throw new HostInvokeError("The runner is not registered.", {
              kind: "runner",
              runnerFailure: {
                kind: "runner_unknown",
                runnerId,
                message: "The runner is not registered.",
                nextAction: "Select a registered runner.",
              },
            });
        },
      },
      subscribeTaskStream: async (_input, onFrame) => {
        emit = onFrame;
        return { subscriptionId: "stream-1", acknowledge: async () => {}, unsubscribe: () => {} };
      },
    });
    const { queryClient } = createTestClientConnection({ host });
    const onDegraded = mock(() => {});
    const onWorkspaceFailures = mock((_failures: ReadonlyMap<unknown, unknown>) => {});
    const controller = createHostTaskStreamController(
      host,
      { listSessionTaskIds: () => [], removeTaskSessions: () => {} },
      {
        queryClient,
        getOpenWorkspaces: () => [workspaceRefFixture()],
        getActiveWorkspace: () => workspaceRefFixture(),
        getWorkspace: (workspaceId) => ({ workspaceId, workspaceName: "Workspace", checkouts }),
        onDegraded,
        onWorkspaceFailures,
      },
    );
    await controller.start();
    emit({
      type: "snapshot_required",
      cursor: { epoch: "11111111-1111-4111-8111-111111111111", sequence: 1 },
      reason: "buffer_gap",
    });
    await flush();
    await flush();
    expect(refreshed.toSorted()).toEqual(list.runners.map((row) => row.runnerId).toSorted());
    expect(onDegraded).not.toHaveBeenCalled();
    expect(onWorkspaceFailures.mock.calls.flatMap(([failures]) => [...failures])).toEqual([]);
    await controller.stop();
  });

  test("puts a task saved on the host into the cached task list", async () => {
    const saved: TaskCard = createTaskCardFixture({ id: "task-1", description: "Old" });
    let emit: (frame: TaskStreamFrame) => void = () => {
      throw new Error("The task stream is not open.");
    };
    const host = createTestHostConnection({
      client: { tasksList: async () => [toWireTaskCard(saved)] },
      subscribeTaskStream: async (_input, onFrame) => {
        emit = onFrame;
        return { subscriptionId: "stream-1", acknowledge: async () => {}, unsubscribe: () => {} };
      },
    });
    const { queryClient } = createTestClientConnection({ host });
    queryClient.setQueryData<RepoTaskData>(taskQueryKeys.repoData(workspaceRefFixture()), {
      tasks: [saved],
    });
    const onDegraded = mock(() => {});
    const controller = createHostTaskStreamController(
      host,
      { listSessionTaskIds: () => [], removeTaskSessions: () => {} },
      {
        queryClient,
        getOpenWorkspaces: () => [workspaceRefFixture()],
        getActiveWorkspace: () => workspaceRefFixture(),
        getWorkspace: (workspaceId) => ({
          workspaceId,
          workspaceName: "Workspace",
          checkouts: testWorkspaceRecordCheckouts("/repo"),
        }),
        onDegraded,
        onWorkspaceFailures: () => {},
      },
    );
    await controller.start();

    const edited = { ...saved, description: "New", updatedAt: "2026-10-21T10:00:00.000Z" };
    emit({
      type: "change",
      cursor: { epoch: "11111111-1111-4111-8111-111111111111", sequence: 0 },
      event: {
        kind: "tasks_updated",
        workspaceId: "workspace-1",
        boardChanges: { artifactChanges: [], cards: [toWireTaskCard(edited)], doneVisibleDays: 1 },
        eventId: "event-1",
        taskIds: ["task-1"],
        removedTaskIds: [],
        statusChanges: [],
        taskSnapshots: [
          {
            workflow: specPlanBuildWorkflow.reference,
            id: "task-1",
            title: saved.title,
            status: saved.status,
          },
        ],
        emittedAt: "2026-10-21T10:00:00.000Z",
      },
    });
    await flush();

    const cached = queryClient.getQueryData<RepoTaskData>(
      taskQueryKeys.repoData(workspaceRefFixture()),
    );
    expect(cached?.tasks.map((task) => task.description)).toEqual(["New"]);
    expect(onDegraded).not.toHaveBeenCalled();
    await controller.stop();
  });
});
