import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { useQuery } from "@tanstack/react-query";
import type { HostClient } from "@openducktor/host-client";
import type { PropsWithChildren } from "react";
import {
  createSharedBoardWorkflows,
  createWorkflowTaskCardFixture,
} from "@openducktor/workflows/test-support";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { toWireTaskCard } from "../../test-support/shared-test-fixtures";
import { useTaskActionTasks } from "../../queries/use-task-action-tasks";
import { taskQueryKeys, unfilteredRepoTaskDataQueryOptions } from "../../queries/tasks";
import { taskStopImpactQueryKeys } from "../../queries/task-stop-impact";
import { draftHasMeaningfulContent } from "../../drafts/agent-chat-composer-message-parts";
import { useWorkflowEventActions } from "./use-workflow-event-actions";

/** Renders the hook on a workspace with the two workflows of a shared board. */
const createActionsHarness = (
  { alpha, beta, board, catalog }: ReturnType<typeof createSharedBoardWorkflows>,
  client: Partial<HostClient>,
  useActions: () => ReturnType<typeof useWorkflowEventActions>,
) => {
  const feedback = createFeedbackFake();
  const connection = createTestClientConnection({
    feedback,
    scheduleTask: () => () => {},
    client: {
      workflowCatalogGet: async () => catalog,
      workspaceWorkflowGet: async () => ({
        hostInstanceId: "mixed-host",
        board,
        workflows: [alpha.reference, beta.reference],
        newTaskWorkflows: [alpha.reference],
        newTaskWorkflow: alpha.reference,
      }),
      ...client,
    },
  });
  const harness = createHookHarness(useActions, undefined, {
    wrapper: ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
  return { connection, feedback, harness };
};

test("plain workflow events block duplicate taps and leave view updates to the task stream", async () => {
  const workflows = createSharedBoardWorkflows();
  const { alpha, board } = workflows;
  const before = createWorkflowTaskCardFixture(alpha, board, {
    runnerId: TEST_RUNNER_ID,
    id: "task-alpha",
    status: "shared_review",
  });
  const after = toWireTaskCard(
    createWorkflowTaskCardFixture(alpha, board, {
      runnerId: TEST_RUNNER_ID,
      id: before.id,
      status: "alpha_hold",
    }),
  );
  const saved = Promise.withResolvers<typeof after>();
  const apply = mock(() => saved.promise);
  const launch = mock(() => {});
  const list = mock(async () => [after]);
  const { connection, feedback, harness } = createActionsHarness(
    workflows,
    { taskApplyEvent: apply, tasksList: list },
    () =>
      useWorkflowEventActions(
        "workspace",
        useTaskActionTasks({ workspaceId: "workspace" }, []),
        launch,
      ),
  );
  connection.queryClient.setQueryData(
    taskQueryKeys.unfilteredRepoData({ workspaceId: "workspace" }),
    {
      tasks: [before],
    },
  );
  try {
    await harness.mount();
    await harness.run((actions) => {
      actions.onApplyEvent(before.id, "alpha_hold", []);
      actions.onApplyEvent(before.id, "alpha_hold", []);
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ workspaceId: "workspace" }, before.id, "alpha_hold");
    expect(feedback.shownOf("info")[0]?.message).toBe("Updating task");
    await harness.run(() => saved.resolve(after));
    await harness.waitFor(() => feedback.dismissed.length === 1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(feedback.shownOf("error")).toEqual([]);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test.each([
  { outcome: "success", observed: false },
  { outcome: "success", observed: true },
  { outcome: "denied", observed: false },
  { outcome: "changed_workflow", observed: false },
] as const)(
  "plain events retain their following launch without a task reread: %j",
  async ({ outcome, observed }) => {
    const workflows = createSharedBoardWorkflows();
    const { alpha, beta, board } = workflows;
    const before = createWorkflowTaskCardFixture(alpha, board, {
      runnerId: TEST_RUNNER_ID,
      id: "event-task",
      status: "shared_review",
    });
    const after = toWireTaskCard(
      createWorkflowTaskCardFixture(outcome === "changed_workflow" ? beta : alpha, board, {
        runnerId: TEST_RUNNER_ID,
        id: before.id,
        status: "shared_review",
      }),
    );
    const launch = mock(() => {});
    const apply = mock(async () => {
      if (outcome === "denied") throw new Error("Host denied event");
      return after;
    });
    const list = mock(async () => [after]);
    const listAll = mock(async () => [after]);
    const { connection, feedback, harness } = createActionsHarness(
      workflows,
      { taskApplyEvent: apply, tasksList: list, tasksListAll: listAll },
      () => {
        useQuery({
          ...unfilteredRepoTaskDataQueryOptions({ workspaceId: "workspace" }),
          enabled: observed,
        });
        return useWorkflowEventActions("workspace", [before], launch);
      },
    );
    connection.queryClient.setQueryData(
      taskQueryKeys.unfilteredRepoData({ workspaceId: "workspace" }),
      {
        tasks: [before],
      },
    );
    try {
      await harness.mount();
      await harness.run((flow) =>
        flow.onApplyEvent(before.id, "alpha_submit", ["alpha_write_start"]),
      );
      await harness.waitFor(() => feedback.dismissed.length > 0);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(list).not.toHaveBeenCalled();
      expect(listAll).not.toHaveBeenCalled();
      if (outcome === "success")
        expect(launch).toHaveBeenCalledWith(
          before.id,
          "alpha_write_start",
          expect.objectContaining({ status: "shared_review" }),
        );
      else {
        expect(launch).not.toHaveBeenCalled();
        expect(feedback.shownOf("error")[0]?.options?.description).toContain(
          outcome === "denied" ? "Host denied" : "do not run its action again",
        );
      }
    } finally {
      await harness.unmount();
      await connection.dispose();
    }
  },
);

test.each([{ outcome: "terminal" }, { outcome: "nonterminal" }, { outcome: "denied" }] as const)(
  "workflow draft cleanup follows the host result: %j",
  async ({ outcome }) => {
    const workflows = createSharedBoardWorkflows();
    const { alpha, board } = workflows;
    const eventId = outcome === "nonterminal" ? "alpha_hold" : "alpha_approve";
    const before = createWorkflowTaskCardFixture(alpha, board, {
      runnerId: TEST_RUNNER_ID,
      id: "draft-task",
      status: "alpha_approval",
      artifactSummary: {
        ...alpha.emptyArtifactSummary(),
        alpha_review: { present: true, verdict: "accept" },
      },
    });
    const after = toWireTaskCard(
      createWorkflowTaskCardFixture(alpha, board, {
        ...toWireTaskCard(before),
        status: outcome === "nonterminal" ? "alpha_hold" : "closed",
      }),
    );
    const session = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "writer-session",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/task",
      role: "alpha_writer",
      startedAt: "2026-11-01T00:00:00.000Z",
      selectedModel: null,
    };
    const saved = Promise.withResolvers<typeof after>();
    const mutation = mock(() => saved.promise);
    const { connection, feedback, harness } = createActionsHarness(
      workflows,
      {
        taskApplyEvent: mutation,
        tasksList: async () => [after],
        agentSessionsListForTasks: async (_repo, ids) =>
          ids.map((taskId) => ({ taskId, agentSessions: [session] })),
      },
      () => useWorkflowEventActions("workspace", [before], () => {}),
    );
    const identity = { workspaceId: "workspace", ...session };
    const draft = {
      segments: [{ id: "text", kind: "text" as const, text: "Unsent instructions" }],
      attachments: [
        { id: "attachment", kind: "pdf" as const, name: "notes.pdf", path: "/repo/notes.pdf" },
      ],
    };
    connection.drafts.chat.set(identity, before.id, draft);
    await connection.drafts.chat.flush(identity);
    const impact = taskStopImpactQueryKeys.get(
      { workspaceId: "workspace" },
      [before.id],
      "close",
      null,
    );
    connection.queryClient.setQueryData(impact, {});
    await harness.mount();
    try {
      await harness.run((flow) => flow.onApplyEvent(before.id, eventId, []));
      await harness.waitFor(() => mutation.mock.calls.length === 1);
      expect(connection.drafts.chat.hydrate(identity, before.id)).toEqual(draft);
      await harness.run(() => {
        if (outcome === "denied") saved.reject(new Error("Host denied action"));
        else saved.resolve(after);
      });
      await harness.waitFor(() => feedback.dismissed.length > 0);
      expect(mutation).toHaveBeenCalledTimes(1);
      const stored = connection.drafts.chat.hydrate(identity, before.id);
      if (outcome === "terminal") {
        expect(draftHasMeaningfulContent(stored)).toBe(false);
      } else expect(stored).toEqual(draft);
      expect(connection.queryClient.getQueryState(impact)?.isInvalidated).toBe(
        outcome !== "nonterminal",
      );
      expect(feedback.shownOf("error")).toHaveLength(outcome === "denied" ? 1 : 0);
    } finally {
      await harness.unmount();
      await connection.dispose();
    }
  },
);
