import { Effect } from "effect";
import { createTaskService, type TaskStorePort, task } from "./test-support/task-workflow-harness";

describe("createTaskService build and review", () => {
  test.each(["in_progress", "ai_review", "human_review", "blocked"] as const)(
    "the build-blocked agent event accepts %s and preserves task documents",
    async (status) => {
      const current = task({
        id: "task-1",
        status,
        artifactSummary: {
          spec: { present: true },
          plan: { present: true },
          qaReport: { present: true, verdict: "approved" },
        },
      });
      const transitions: unknown[] = [];
      const taskStore: TaskStorePort = {
        listTasks: () => Effect.succeed([current]),
        transitionTask: (input) => {
          transitions.push(input);
          return Effect.succeed({ ...current, status: "blocked" as const });
        },
      };
      const result = await Effect.runPromise(
        createTaskService({ taskStore }).applyAgentEvent({
          workspaceId: "repo",
          taskId: current.id,
          eventId: "build-blocked",
        }),
      );
      expect(result.status).toBe("blocked");
      expect(result.availableActions).toContain("open_builder");
      expect(result.artifactSummary).toEqual(current.artifactSummary);
      expect(transitions).toMatchObject(
        status === "blocked"
          ? []
          : [{ workspaceId: "repo", taskId: current.id, status: "blocked", cause: {} }],
      );
    },
  );

  test.each(["open", "closed"] as const)(
    "the build-blocked agent event rejects %s without writing",
    async (status) => {
      const transitions: unknown[] = [];
      const taskStore: TaskStorePort = {
        listTasks: () => Effect.succeed([task({ id: "task-1", status })]),
        transitionTask: (input) => {
          transitions.push(input);
          return Effect.succeed(task({ status: "blocked" }));
        },
      };
      await expect(
        Effect.runPromise(
          createTaskService({ taskStore }).applyAgentEvent({
            workspaceId: "repo",
            taskId: "task-1",
            eventId: "build-blocked",
          }),
        ),
      ).rejects.toThrow(`build-blocked is not allowed for task task-1 (task) from ${status}`);
      expect(transitions).toMatchObject([]);
    },
  );
  test("resumes a blocked build through a targeted task load", async () => {
    const calls: unknown[] = [];
    const resumedTask = task({ id: "task-1", status: "in_progress" });
    const taskStore: TaskStorePort = {
      getTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "get", input });
          return task({ id: "task-1", status: "blocked" });
        }),
      transitionTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "transition", input });
          return resumedTask;
        }),
    };
    const resumed = await Effect.runPromise(
      createTaskService({ taskStore }).applyAgentEvent({
        workspaceId: "repo",
        taskId: "task-1",
        eventId: "build-resumed",
      }),
    );
    expect(calls).toMatchObject([
      { type: "get", input: { workspaceId: "repo", taskId: "task-1" } },
      {
        type: "transition",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          status: "in_progress",
          cause: {},
        },
      },
    ]);
    expect(resumed).toMatchObject({
      id: "task-1",
      status: "in_progress",
      availableActions: expect.arrayContaining(["open_builder"]),
    });
  });
  test("returns the current task without store mutation when resumed build is already in progress", async () => {
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ id: "task-1", status: "in_progress" })),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).applyAgentEvent({
          workspaceId: "repo",
          taskId: "task-1",
          eventId: "build-resumed",
        }),
      ),
    ).resolves.toMatchObject({ id: "task-1", status: "in_progress" });
  });
  test("completes a build into human review when QA is already approved", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      listTasks: (input) =>
        Effect.sync(() => {
          calls.push({ type: "list", input });
          return [
            task({
              id: "task-1",
              status: "blocked",
              artifactSummary: {
                spec: { present: false },
                plan: { present: false },
                qaReport: { present: true, verdict: "approved" },
              },
            }),
          ];
        }),
      transitionTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "transition", input });
          return task({ id: "task-1", status: "human_review" });
        }),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).applyAgentEvent({
          workspaceId: "repo",
          taskId: "task-1",
          eventId: "build-completed",
        }),
      ),
    ).resolves.toMatchObject({ id: "task-1", status: "human_review" });
    expect(calls).toMatchObject([
      { type: "list", input: { workspaceId: "repo" } },
      {
        type: "transition",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          status: "human_review",
          cause: { signal: "taskProgressedToHumanReview", sourceRole: "build" },
        },
      },
    ]);
  });
  test("returns review tasks unchanged from duplicate build completion", async () => {
    const taskStore: TaskStorePort = {
      listTasks: () => Effect.succeed([task({ id: "task-1", status: "human_review" })]),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).applyAgentEvent({
          workspaceId: "repo",
          taskId: "task-1",
          eventId: "build-completed",
        }),
      ),
    ).resolves.toMatchObject({ id: "task-1", status: "human_review" });
  });
  test.each(["open", "in_progress", "blocked", "closed"] as const)(
    "Request Changes rejects %s without writing, because its action is unavailable",
    async (status) => {
      const current = task({ id: "task-1", status });
      const transitions: unknown[] = [];
      const service = createTaskService({
        taskStore: {
          getTaskMetadata: () =>
            Effect.succeed({
              artifacts: {},
              agentSessions: [],
            }),
          getTask: () => Effect.succeed(current),
          transitionTask: (input) =>
            Effect.sync(() => {
              transitions.push(input);
              return { ...current, status: input.status };
            }),
        },
      });

      const result = await Effect.runPromise(
        Effect.result(
          service.applyTaskEvent({
            workspaceId: "repo",
            taskId: current.id,
            eventId: "human-request-changes",
          }),
        ),
      );

      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "TaskPolicyError" } });
      expect(transitions).toMatchObject([]);
    },
  );

  test("requests human changes after checking direct merge metadata", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTaskMetadata: (input) =>
        Effect.sync(() => {
          calls.push({ type: "metadata", input });
          return {
            artifacts: {},
            agentSessions: [],
          };
        }),
      getTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "get", input });
          return task({ id: "task-1", status: "human_review" });
        }),
      transitionTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "transition", input });
          return task({ id: "task-1", status: "in_progress" });
        }),
    };
    const reopened = await Effect.runPromise(
      createTaskService({ taskStore }).applyTaskEvent({
        workspaceId: "repo",
        taskId: "task-1",
        eventId: "human-request-changes",
      }),
    );
    expect(calls).toMatchObject([
      { type: "get", input: { workspaceId: "repo", taskId: "task-1" } },
      { type: "metadata", input: { workspaceId: "repo", taskId: "task-1" } },
      { type: "get", input: { workspaceId: "repo", taskId: "task-1" } },
      {
        type: "transition",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          status: "in_progress",
          cause: {},
        },
      },
    ]);
    expect(reopened).toMatchObject({
      id: "task-1",
      status: "in_progress",
      availableActions: expect.arrayContaining(["open_builder"]),
    });
  });
  test("blocks human change requests when direct merge metadata is pending", async () => {
    const taskStore: TaskStorePort = {
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: {},
          directMerge: {
            method: "merge_commit",
            sourceBranch: "odt/task-1",
            targetBranch: { remote: "origin", branch: "main" },
            mergedAt: "2026-05-10T00:00:00.000Z",
          },
          agentSessions: [],
        }),
      getTask: () => Effect.succeed(task({ id: "task-1", status: "human_review" })),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).applyTaskEvent({
          workspaceId: "repo",
          taskId: "task-1",
          eventId: "human-request-changes",
        }),
      ),
    ).rejects.toThrow("Task task-1 has a local direct merge that is not published.");
  });
});
