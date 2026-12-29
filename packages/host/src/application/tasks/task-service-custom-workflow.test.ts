import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createExistingPathsFilesystemTestDouble,
  createWorkspaceSettingsServiceTestDouble,
} from "../../test-support/service-test-doubles";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { IssueType } from "@openducktor/contracts";
import { createTaskWorkflow } from "@openducktor/workflows";
import {
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import { Effect, Exit } from "effect";
import { z } from "zod";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { BUILTIN_TASK_ASSIGNMENT, createTaskWorkflowVersionCache } from "./task-workflows";
import {
  createTestWorkflowLibraryStore,
  publishReviewWorkflow,
} from "../../test-support/workflow-library-fixtures";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import { reviewTaskWorkflows, singleTaskWorkflow } from "../../test-support/task-workflows";
import { HostOperationError } from "../../effect/host-errors";
import type { WorkflowArtifactSaveInput } from "./task-inputs";
import {
  createBuildSettingsConfig,
  createBuildStartGitPort,
  createBuildSystemCommands,
  createBuildWorkspaceSettingsService,
  createTaskService,
} from "./test-support/task-workflow-harness";

let harness: SqliteTaskStoreTestHarness;

beforeEach(async () => {
  harness = await createSqliteTaskStoreHarness({ taskWorkflows: reviewTaskWorkflows });
});

afterEach(async () => {
  await harness.cleanup();
});

const service = (taskWorkflows: TaskWorkflowResolver = reviewTaskWorkflows) =>
  createTaskService({
    atomicTaskStore: harness.store,
    taskWorkflows,
    gitPort: createBuildStartGitPort({ calls: [] }),
    settingsConfig: createBuildSettingsConfig(),
    filesystem: createExistingPathsFilesystemTestDouble(new Set([harness.repoPath])),
    systemCommands: createBuildSystemCommands([]),
    workspaceSettingsService: createBuildWorkspaceSettingsService({
      workspaceId: harness.workspaceId,
      repoPath: harness.repoPath,
      hooks: { beforeWorktreeRemoval: [] },
    }),
  });

const createArticle = () =>
  Effect.runPromise(
    service().createTask({
      workspaceId: harness.workspaceId,
      task: { title: "Launch post", issueType: "feature", priority: 2 },
    }),
  );

const save = (taskId: string, code: string, updatedBy: string, verdict?: string) => {
  const input: WorkflowArtifactSaveInput = {
    workspaceId: harness.workspaceId,
    taskId,
    code,
    markdown: `# ${code} by ${updatedBy}`,
    submit: true,
    sourceTool: "odt_set_task_artifact",
    updatedBy,
  };
  if (verdict !== undefined) input.verdict = verdict;
  return Effect.runPromise(service().workflowArtifactSave(input));
};

const status = async (taskId: string): Promise<string | undefined> => {
  const card = await Effect.runPromise(
    service().findTask({ workspaceId: harness.workspaceId, taskId }),
  );
  return card?.status;
};

const artifactRowsSchema = z.array(
  z.object({
    artifact_id: z.string(),
    code: z.string(),
    revision: z.number(),
    verdict: z.string().nullable(),
    source_tool: z.string(),
    updated_by: z.string(),
  }),
);

const readArtifactRows = (taskId: string) => {
  const database = new Database(harness.databasePath, { readonly: true });
  const statement = database.prepare(
    "select artifact_id, code, revision, verdict, source_tool, updated_by from task_artifacts where task_id = ? and classification = 'workflow' order by code, revision",
  );
  try {
    return artifactRowsSchema.parse(statement.all(taskId));
  } finally {
    // An open statement keeps the file open, and Windows then cannot remove the test directory.
    statement.finalize();
    database.close();
  }
};

describe("task service with a custom task workflow", () => {
  test("creates a task in the initial state with the roles and artifacts of its workflow", async () => {
    const card = await createArticle();

    expect(card.status).toBe("open");
    expect(card.issueType).toBe("feature");
    expect(Object.keys(card.agentWorkflows)).toEqual(["writer", "editor"]);
    expect(Object.keys(card.artifactSummary)).toEqual(["draft", "review"]);
    expect(card.availableActions).toContain("start_write");
  });

  test("rejects an issue type that the workflow does not support", async () => {
    const result = await Effect.runPromiseExit(
      service().createTask({
        workspaceId: harness.workspaceId,
        task: { title: "Task", issueType: "task", priority: 2 },
      }),
    );

    expect(String(result)).toContain(
      'Issue type task is not in task workflow "review". Use feature, bug.',
    );
  });

  test("creates tasks only of the one issue type that a workflow supports", async () => {
    const definition = reviewTaskDefinition();
    definition.issueTypes = [{ id: "bug", label: "Fix" }];
    const taskWorkflows = singleTaskWorkflow(
      createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles),
    );
    await harness.cleanup();
    harness = await createSqliteTaskStoreHarness({ taskWorkflows });
    const create = (issueType: IssueType) =>
      Effect.runPromiseExit(
        service(taskWorkflows).createTask({
          workspaceId: harness.workspaceId,
          task: { title: issueType, issueType, priority: 2 },
        }),
      );

    const bug = await create("bug");
    expect(Exit.isSuccess(bug) && bug.value.issueType).toBe("bug");
    for (const issueType of ["feature", "task"] as const) {
      const rejected = await create(issueType);
      expect(Exit.isFailure(rejected)).toBe(true);
      expect(String(rejected)).toContain(
        `Issue type ${issueType} is not in task workflow "review". Use bug.`,
      );
    }
  });

  test("moves a task with its start event, artifact saves, and review verdicts", async () => {
    const { id } = await createArticle();

    await Effect.runPromise(
      service().applyStartEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "start-writing",
      }),
    );
    expect(await status(id)).toBe("writing");

    await save(id, "draft", "writer");
    expect(await status(id)).toBe("reviewing");
    await save(id, "review", "editor", "revise");
    expect(await status(id)).toBe("writing");
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    expect(await status(id)).toBe("approval");

    const row = (code: string, revision: number, updatedBy: string, verdict: string | null) => ({
      artifact_id: `workflow:${id}:${code}`,
      code,
      revision,
      verdict,
      source_tool: "odt_set_task_artifact",
      updated_by: updatedBy,
    });
    expect(readArtifactRows(id)).toEqual([
      row("draft", 1, "writer", null),
      row("draft", 2, "writer", null),
      row("review", 1, "editor", "revise"),
      row("review", 2, "editor", "accept"),
    ]);
    const card = await Effect.runPromise(
      service().findTask({
        workspaceId: harness.workspaceId,
        taskId: id,
      }),
    );
    expect(card?.artifactSummary.review).toMatchObject({ present: true, verdict: "accept" });
  });

  test("rejects a verdict that the review artifact does not declare", async () => {
    const { id } = await createArticle();

    const result = await Effect.runPromiseExit(
      service().workflowArtifactSave({
        workspaceId: harness.workspaceId,
        taskId: id,
        code: "review",
        markdown: "# Review",
        submit: true,
        verdict: "approved",
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
      }),
    );

    expect(String(result)).toContain("accept or revise");
    expect(readArtifactRows(id)).toEqual([]);
  });

  test("applies an event action without a host effect", async () => {
    const { id } = await createArticle();
    await Effect.runPromise(
      service().applyStartEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "start-writing",
      }),
    );
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");

    const card = await Effect.runPromise(
      service().applyTaskEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "hold",
      }),
    );

    expect(card.status).toBe("paused");
  });

  test("rejects an event whose action is not available for the task", async () => {
    const { id } = await createArticle();
    await Effect.runPromise(
      service().applyStartEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "start-writing",
      }),
    );
    await save(id, "draft", "writer");

    const result = await Effect.runPromiseExit(
      service().applyTaskEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "hold",
      }),
    );

    expect(String(result)).toContain("No action that sends hold is available");
    expect(await status(id)).toBe("reviewing");
  });

  test.each([
    ["submit-draft", "not sent by an event action"],
    ["missing", "not sent by an event action"],
  ])("rejects event %s through the event command", async (eventId, message) => {
    const { id } = await createArticle();

    const result = await Effect.runPromiseExit(
      service().applyTaskEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId,
      }),
    );

    expect(String(result)).toContain(message);
    expect(await status(id)).toBe("open");
  });

  test("pauses, resumes, and completes the writing with the agent events of the workflow", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));

    await Effect.runPromise(service().applyAgentEvent({ ...input, eventId: "pause-writing" }));
    expect(await status(id)).toBe("paused");
    await Effect.runPromise(service().applyAgentEvent({ ...input, eventId: "resume-writing" }));
    expect(await status(id)).toBe("writing");

    const denied = await Effect.runPromiseExit(
      service().applyAgentEvent({ ...input, eventId: "finish-writing" }),
    );
    expect(String(denied)).toContain("Save the draft first");

    await Effect.runPromise(
      service().workflowArtifactSave({
        ...input,
        code: "draft",
        markdown: "# Draft",
        submit: false,
        sourceTool: "odt_set_task_artifact",
        updatedBy: "writer",
      }),
    );
    expect(await status(id)).toBe("writing");
    await Effect.runPromise(service().applyAgentEvent({ ...input, eventId: "finish-writing" }));
    expect(await status(id)).toBe("reviewing");
  });

  test("rejects an event that agents cannot send through the agent event command", async () => {
    const { id } = await createArticle();
    const result = await Effect.runPromiseExit(
      service().applyAgentEvent({
        workspaceId: harness.workspaceId,
        taskId: id,
        eventId: "drop-review",
      }),
    );
    expect(String(result)).toContain(
      'Event drop-review is not an agent event of task workflow "review".',
    );
    expect(await status(id)).toBe("open");
  });

  test("requests changes on a reviewed task with a plain event", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");

    await Effect.runPromise(service().applyTaskEvent({ ...input, eventId: "request-rewrite" }));
    expect(await status(id)).toBe("writing");
  });

  test("closes and resets a task of a workflow that declares no close or reset", async () => {
    const { actions, events } = reviewTaskDefinition();
    expect([...actions, ...events].map(({ id }) => id).join(" ")).not.toMatch(/close|reset/);
    const close = (taskId: string) =>
      Effect.runPromise(
        service().closeTask({ workspaceId: harness.workspaceId, taskId, removeWorktree: true }),
      );
    const fresh = await createArticle();
    expect((await close(fresh.id)).status).toBe("closed");
    expect((await close(fresh.id)).status).toBe("closed");

    const reviewed = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: reviewed.id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(reviewed.id, "draft", "writer");
    expect(await status(reviewed.id)).toBe("reviewing");
    const reset = await Effect.runPromise(service().resetTask(input));
    expect(reset.status).toBe("open");
    expect(reset.artifactSummary.draft).toEqual({ present: false });
    expect((await Effect.runPromise(service().resetTask(input))).status).toBe("open");

    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    expect((await close(reviewed.id)).status).toBe("closed");
    const denied = await Effect.runPromiseExit(service().resetTask(input));
    expect(String(denied)).toContain("is closed, so it cannot reset");
    expect(await status(reviewed.id)).toBe("closed");
  });

  test("Reset Task releases the runner, and an event that keeps the worktree keeps it", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    const first = { ...input, runnerId: TEST_RUNNER_ID };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    await Effect.runPromise(harness.store.reserveTaskRunner(first));
    await Effect.runPromise(harness.store.settleTaskRunner(first, "prepared"));

    const dropped = await Effect.runPromise(
      service().applyTaskEvent({ ...input, eventId: "drop-review" }),
    );
    expect(dropped.runnerId).toBe(TEST_RUNNER_ID);

    const reset = await Effect.runPromise(service().resetTask(input));
    expect(reset).toMatchObject({ status: "open", runnerId: null, pendingRunnerId: null });
    // The next start can use any runner.
    expect(await Effect.runPromise(harness.store.reserveTaskRunner(first))).toBe("reserved");
  });

  test("an unpublished local merge blocks workflow events and Reset Task until Close Task", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    const card = () => Effect.runPromise(service().findTask(input));
    expect((await card())?.availableActions).toEqual(
      expect.arrayContaining(["approve", "request_rewrite", "drop_review", "hold"]),
    );
    const directMerge = {
      method: "merge_commit" as const,
      sourceBranch: "odt/launch-post",
      targetBranch: { remote: "origin", branch: "main" },
      mergedAt: "2026-05-10T00:00:00.000Z",
    };
    await Effect.runPromise(harness.store.setDirectMerge({ ...input, directMerge }));
    // The card offers only the approval that publishes the merge and the worktree.reset event.
    const merged = await card();
    expect(merged?.directMerge).toEqual(directMerge);
    expect(merged?.availableActions.toSorted()).toEqual(["approve", "drop_review"]);
    const blocked = "has a local direct merge that is not published";
    const rejections = await Promise.all([
      Effect.runPromiseExit(service().applyTaskEvent({ ...input, eventId: "hold" })),
      Effect.runPromiseExit(service().applyStartEvent({ ...input, eventId: "start-writing" })),
      Effect.runPromiseExit(service().applyAgentEvent({ ...input, eventId: "pause-writing" })),
      Effect.runPromiseExit(service().applyTaskEvent({ ...input, eventId: "request-rewrite" })),
      Effect.runPromiseExit(service().resetTask(input)),
    ]);
    for (const rejection of rejections) expect(String(rejection)).toContain(blocked);
    const submit = await Effect.runPromiseExit(
      service().workflowArtifactSave({
        ...input,
        code: "draft",
        markdown: "# Draft",
        submit: true,
        sourceTool: "odt_set_task_artifact",
        updatedBy: "writer",
      }),
    );
    expect(String(submit)).toContain(blocked);
    expect(await status(id)).toBe("approval");

    const closed = await Effect.runPromise(service().closeTask({ ...input, removeWorktree: true }));
    expect(closed.status).toBe("closed");
  });

  test("an unpublished local merge allows an event with the worktree.reset effect", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    await Effect.runPromise(
      harness.store.setDirectMerge({
        ...input,
        directMerge: {
          method: "merge_commit",
          sourceBranch: "odt/launch-post",
          targetBranch: { remote: "origin", branch: "main" },
          mergedAt: "2026-05-10T00:00:00.000Z",
        },
      }),
    );

    const reset = await Effect.runPromise(
      service().applyTaskEvent({ ...input, eventId: "drop-review" }),
    );
    expect(reset.status).toBe("writing");
    const delivery = await Effect.runPromise(harness.store.getTaskDelivery(input));
    expect(delivery.directMerge).toBeUndefined();
  });

  test("runs the worktree.reset effect of an event, then commits the target state of the event", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    expect(await status(id)).toBe("approval");

    const reset = await Effect.runPromise(
      service().applyTaskEvent({ ...input, eventId: "drop-review" }),
    );

    // drop-review chooses "writing", not the state of a Spec, Plan, Build reset.
    expect(reset.status).toBe("writing");
    expect(reset.artifactSummary.review).toEqual({ present: false });
    expect(reset.artifactSummary.draft).toMatchObject({ present: true });
    expect(readArtifactRows(id).map(({ code }) => code)).toEqual(["draft"]);
  });

  test("commits nothing when a host effect of the event fails", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };
    await Effect.runPromise(service().applyStartEvent({ ...input, eventId: "start-writing" }));
    await save(id, "draft", "writer");
    await save(id, "review", "editor", "accept");
    const placement = { ...input, runnerId: TEST_RUNNER_ID };
    await Effect.runPromise(harness.store.reserveTaskRunner(placement));
    await Effect.runPromise(harness.store.settleTaskRunner(placement, "prepared"));
    const failing = createTaskService({
      atomicTaskStore: harness.store,
      taskWorkflows: reviewTaskWorkflows,
      gitPort: createBuildStartGitPort({ calls: [] }),
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(new Set([harness.repoPath])),
      workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
        readRepoSettings: () =>
          Effect.fail(
            new HostOperationError({
              operation: "test.settings",
              message: "Repository settings are unavailable.",
            }),
          ),
      }),
    });

    const result = await Effect.runPromiseExit(
      failing.applyTaskEvent({ ...input, eventId: "drop-review" }),
    );

    expect(String(result)).toContain("Repository settings are unavailable.");
    expect(await status(id)).toBe("approval");
    expect(readArtifactRows(id).map(({ code }) => code)).toEqual(["draft", "review"]);
  });

  test("commits the start event of a role step and rejects other events", async () => {
    const { id } = await createArticle();
    const input = { workspaceId: harness.workspaceId, taskId: id };

    const rejected = await Effect.runPromiseExit(
      service().applyStartEvent({ ...input, eventId: "hold" }),
    );
    expect(String(rejected)).toContain("starts no step");
    expect(await status(id)).toBe("open");

    const started = await Effect.runPromise(
      service().applyStartEvent({ ...input, eventId: "start-writing" }),
    );
    expect(started.status).toBe("writing");
  });
});

describe("task service with a workflow for each task", () => {
  test("reads, moves, and hides each task with the workflow of that task", async () => {
    // The version cache starts empty, so the first read of the task rows loads the review version.
    const taskWorkflows = createTaskWorkflowVersionCache();
    await harness.cleanup();
    harness = await createSqliteTaskStoreHarness({ taskWorkflows });
    await Effect.runPromise(
      publishReviewWorkflow(
        createTestWorkflowLibraryStore({ ...harness, cache: createTaskWorkflowVersionCache() }),
      ),
    );
    const tasks = service(taskWorkflows);
    const insert = (issueType: IssueType, status: string) =>
      Effect.runPromise(
        harness.store.createTask({
          workspaceId: harness.workspaceId,
          task: { title: issueType, issueType, priority: 2 },
          workflow:
            issueType === "feature"
              ? { workflowId: "review", workflowVersion: 1 }
              : BUILTIN_TASK_ASSIGNMENT,
          status,
        }),
      );
    const article = await insert("feature", "open");
    const builtinTask = await insert("task", "open");

    const cards = await Effect.runPromise(tasks.listTasks({ workspaceId: harness.workspaceId }));
    const card = (id: string) => cards.find((entry) => entry.id === id);
    expect(Object.keys(card(article.id)?.agentWorkflows ?? {})).toEqual(["writer", "editor"]);
    expect(Object.keys(card(article.id)?.artifactSummary ?? {})).toEqual(["draft", "review"]);
    expect(Object.keys(card(builtinTask.id)?.artifactSummary ?? {})).toEqual([
      "spec",
      "plan",
      "qaReport",
    ]);

    const search = () =>
      Effect.runPromise(harness.store.searchTasks({ workspaceId: harness.workspaceId, limit: 10 }));
    expect((await search()).totalCount).toBe(2);
    const input = (taskId: string) => ({
      workspaceId: harness.workspaceId,
      taskId,
    });
    const moved = await Effect.runPromise(
      tasks.applyStartEvent({ ...input(article.id), eventId: "start-writing" }),
    );
    expect(moved.status).toBe("writing");
    const rejected = await Effect.runPromiseExit(
      tasks.applyStartEvent({ ...input(builtinTask.id), eventId: "start-writing" }),
    );
    expect(String(rejected)).toContain("Event start-writing starts no step");

    await Effect.runPromise(tasks.closeTask({ ...input(article.id), removeWorktree: true }));
    await Effect.runPromise(tasks.closeTask({ ...input(builtinTask.id), removeWorktree: true }));
    expect((await Effect.runPromise(tasks.findTask(input(article.id))))?.status).toBe("closed");
    expect((await Effect.runPromise(tasks.findTask(input(builtinTask.id))))?.status).toBe("closed");
    const visible = await Effect.runPromise(
      harness.store.listTasks({ workspaceId: harness.workspaceId, doneVisibleDays: 0 }),
    );
    expect(visible).toEqual([]);
    expect(await search()).toEqual({ tasks: [], totalCount: 0 });
  });
});
