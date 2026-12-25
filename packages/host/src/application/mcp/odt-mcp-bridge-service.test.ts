import { managedCallerStubs } from "../../test-support/managed-caller-stubs";
import { unexpectedSessionTools } from "../../test-support/unexpected-session-tools";
import { testWorkspaceWorkflows } from "../../test-support/task-workflows";
import { specPlanBuildReference } from "@openducktor/workflows/test-support";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";

import {
  createTaskServiceTestDouble,
  createTaskServiceWithMutationProgressTestDouble,
} from "../../test-support/task-service-test-double";
import {
  ODT_MCP_TOOL_NAMES,
  isOdtSubagentToolName,
  type RepoConfig,
  type TaskCard,
  type WorkflowTaskArtifact,
  ODT_MCP_BRIDGE_VERSION,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { collectTaskStatusChanges } from "../../ports/task-status-changes";
import { HostOperationError } from "../../effect/host-errors";
import { TaskAssetError } from "../../effect/task-asset-error";
import type { TaskAssetReadService } from "../task-assets/task-asset-read-service";
import type { CreateTaskUseCaseInput } from "../tasks/task-inputs";
import { createEventPublishingTaskService } from "../tasks/event-publishing-task-service";
import { type TaskSyncService } from "../tasks/sync/task-sync-service";
import { createOdtMcpBridgeService } from "./odt-mcp-bridge-service";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const repoConfig: RepoConfig = {
  workspaceId: "repo",
  workspaceName: "Repo",
  checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo" },
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
};
const taskCard = (overrides: Partial<TaskCard> = {}): TaskCard => ({
  id: "task-1",
  runnerId: null,
  title: "Add bridge",
  description: "Wire the bridge",
  status: "open",
  priority: 2,
  issueType: "feature",
  removeWorktreeOnClose: null,
  workflow: specPlanBuildReference(),
  workflowSteps: [],
  availableActions: [],
  labels: ["mcp"],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: false, completed: false },
    planner: { required: false, canSkip: true, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: false, canSkip: true, available: false, completed: false },
  },
  createdAt: "2026-05-10T10:00:00.000Z",
  updatedAt: "2026-05-10T10:00:00.000Z",
  ...overrides,
});
const workflowArtifact = (taskId: string, code: string, revision = 1): WorkflowTaskArtifact => ({
  artifactId: `workflow:${taskId}:${code}`,
  taskId,
  code,
  classification: "workflow",
  name: specPlanBuildWorkflow.artifact(code)?.label ?? code,
  mediaType: "text/markdown",
  revision,
  updatedAt: "2026-05-10T10:01:00.000Z",
});
type OdtWorkspaceSettingsService = Parameters<
  typeof createOdtMcpBridgeService
>[0]["workspaceSettingsService"];
type OdtTaskService = Parameters<typeof createOdtMcpBridgeService>[0]["taskService"];

const createWorkspaceSettingsService = (): OdtWorkspaceSettingsService =>
  ({
    listWorkspaces() {
      return Effect.tryPromise({
        try: async () => {
          return [
            {
              workspaceId: "repo",
              workspaceName: "Repo",
              abbreviation: null,
              tileColor: null,
              isActive: true,
              checkout: {
                runnerId: TEST_RUNNER_ID,
                repoPath: "/repo",
                hasConfig: true,
                configuredWorktreeBasePath: null,
                defaultWorktreeBasePath: null,
                effectiveWorktreeBasePath: null,
              },
            },
          ];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getLocalRepoConfig() {
      return Effect.tryPromise({
        try: async () => {
          return repoConfig;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  }) satisfies OdtWorkspaceSettingsService;
type TestOdtMcpBridgeServiceInput = Omit<
  Parameters<typeof createOdtMcpBridgeService>[0],
  | "taskService"
  | "taskAssetReadService"
  | "sessionHtmlPreviews"
  | "browserAgentTools"
  | "browserCallers"
  | "callerChains"
  | "savedOwners"
  | "sessionTools"
  | "taskWorkflows"
  | "workspaceWorkflows"
> & {
  taskService: OdtTaskService;
  taskAssetReadService?: TaskAssetReadService;
  workspaceWorkflows?: Parameters<typeof createOdtMcpBridgeService>[0]["workspaceWorkflows"];
  sessionHtmlPreviews?: Parameters<typeof createOdtMcpBridgeService>[0]["sessionHtmlPreviews"];
};
const createOdtMcpBridgeServiceForTest = (input: TestOdtMcpBridgeServiceInput) =>
  createOdtMcpBridgeService({
    taskWorkflows: builtinTaskWorkflows,
    workspaceWorkflows: testWorkspaceWorkflows(builtinTaskWorkflows),
    taskAssetReadService: input.taskAssetReadService ?? {
      read: () => Effect.succeed(null),
      readBatch: () => Effect.succeed({ kind: "missing", assetIds: [] }),
    },
    sessionHtmlPreviews: input.sessionHtmlPreviews ?? {
      publish: () => Effect.die(new Error("Task tools never publish HTML previews.")),
    },
    browserAgentTools: {
      runAgentTool: () => Effect.die(new Error("Task tools never run browser tools.")),
    },
    ...managedCallerStubs(),
    sessionTools: unexpectedSessionTools,
    browserCallers: {
      resolve: () => Effect.die(new Error("Task tools never resolve a browser caller.")),
    },
    ...input,
    taskService: {
      ...input.taskService,
    },
  });
describe("createOdtMcpBridgeService", () => {
  test("model search input errors do not echo arbitrary unknown field names", async () => {
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({}),
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.invokeForwardedSessionTool(
          "odt_list_subagent_models",
          {
            workspaceId: "repo",
            ["🦆".repeat(2000)]: true,
          },
          null,
        ),
      ),
    );
    expect(error.message).toContain("listed model search fields");
    expect(Buffer.byteLength(JSON.stringify(error.message))).toBeLessThan(4096);
  });
  test("reports MCP tool coverage, the active states of the host workflows, and workspaces", async () => {
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({}),
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    await expect(Effect.runPromise(service.ready())).resolves.toEqual({
      bridgeVersion: ODT_MCP_BRIDGE_VERSION,
      toolNames: ODT_MCP_TOOL_NAMES.filter((name) => !isOdtSubagentToolName(name)),
      activeStatuses: [
        "open",
        "spec_ready",
        "ready_for_dev",
        "in_progress",
        "blocked",
        "ai_review",
        "human_review",
      ],
    });
    await expect(Effect.runPromise(service.listWorkspaces({}))).resolves.toMatchObject({
      workspaces: [{ workspaceId: "repo", name: "Repo" }],
    });
  });
  test("reports the active states of the versions that tasks still use", async () => {
    const base = testWorkspaceWorkflows(builtinTaskWorkflows);
    const catalog = await Effect.runPromise(base.catalog());
    const builtin = catalog.workflows[0]!;
    const older = {
      ...builtin,
      definition: {
        ...builtin.definition,
        id: "older-flow",
        states: [...builtin.definition.states, { id: "legacy", label: "Legacy" }],
      },
    };
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({}),
      workspaceSettingsService: createWorkspaceSettingsService(),
      workspaceWorkflows: {
        ...base,
        catalog: () => Effect.succeed({ ...catalog, workflows: [...catalog.workflows, older] }),
      },
    });

    expect((await Effect.runPromise(service.ready())).activeStatuses).toContain("legacy");
  });
  test("reads a requested asset batch in caller order through the owned task scope", async () => {
    const firstAssetId = "28cb7c3d-5ec4-47e8-bffe-090223eae3b7";
    const secondAssetId = "96d20c03-a470-47f6-9472-1a1d34cd23df";
    const calls: unknown[] = [];
    const taskAssetReadService: TaskAssetReadService = {
      read: () => Effect.succeed(null),
      readBatch(input) {
        calls.push(input);
        return Effect.succeed({
          kind: "available",
          assets: [
            {
              assetId: firstAssetId,
              asset: {
                bytes: Uint8Array.from([1, 2, 3]),
                mediaType: "image/png" as const,
                headers: {
                  "Cache-Control": "private, no-store",
                  "Content-Disposition": 'inline; filename="first.png"',
                  "Content-Type": "image/png",
                  "X-Content-Type-Options": "nosniff",
                },
              },
            },
            {
              assetId: secondAssetId,
              asset: {
                bytes: Uint8Array.from([4, 5]),
                mediaType: "image/webp" as const,
                headers: {
                  "Cache-Control": "private, no-store",
                  "Content-Disposition": 'inline; filename="second.webp"',
                  "Content-Type": "image/webp",
                  "X-Content-Type-Options": "nosniff",
                },
              },
            },
          ],
        });
      },
    };
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({
        findTask: ({ taskId }) => Effect.succeed(taskId === "task-1" ? taskCard() : null),
        listTaskReferences: () => Effect.succeed([{ id: "task-1", title: "Add bridge" }]),
      }),
      taskAssetReadService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    await expect(
      Effect.runPromise(
        service.invoke("odt_read_task_assets", {
          workspaceId: "repo",
          taskId: "Add bridge",
          assetIds: [firstAssetId, secondAssetId],
        }),
      ),
    ).resolves.toEqual({
      assets: [
        {
          assetId: firstAssetId,
          mediaType: "image/png",
          byteSize: 3,
          dataBase64: "AQID",
        },
        {
          assetId: secondAssetId,
          mediaType: "image/webp",
          byteSize: 2,
          dataBase64: "BAU=",
        },
      ],
    });
    expect(calls).toEqual([
      {
        workspaceId: "repo",
        taskId: "task-1",
        scope: "description",
        assetIds: [firstAssetId, secondAssetId],
      },
    ]);
  });

  test("fails the whole asset batch when any requested asset is unavailable", async () => {
    const availableAssetId = "28cb7c3d-5ec4-47e8-bffe-090223eae3b7";
    const missingAssetId = "96d20c03-a470-47f6-9472-1a1d34cd23df";
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({
        findTask: () => Effect.succeed(taskCard()),
      }),
      taskAssetReadService: {
        read: () => Effect.succeed(null),
        readBatch: () =>
          Effect.succeed({
            kind: "missing",
            assetIds: [missingAssetId],
          }),
      },
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        service.invoke("odt_read_task_assets", {
          workspaceId: "repo",
          taskId: "task-1",
          assetIds: [availableAssetId, missingAssetId],
        }),
      ),
    );
    expect(error).toMatchObject({
      message: "One or more requested task description assets were not found.",
      details: {
        field: "assetIds",
        taskId: "task-1",
        missingAssetIds: [missingAssetId],
      },
    });
  });

  test("keeps task asset read failures actionable at the bridge boundary", async () => {
    const assetId = "28cb7c3d-5ec4-47e8-bffe-090223eae3b7";
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({
        findTask: () => Effect.succeed(taskCard()),
      }),
      taskAssetReadService: {
        read: () => Effect.succeed(null),
        readBatch() {
          return Effect.fail(
            new TaskAssetError({
              operation: "serve",
              code: "database",
              taskId: "task-1",
              assetIds: [assetId],
              failedPhase: "validate_registered_byte_size",
              durableState: "unchanged",
              retryAllowed: false,
              message: "Task asset content does not match its registry entry.",
            }),
          );
        },
      },
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        service.invoke("odt_read_task_assets", {
          workspaceId: "repo",
          taskId: "task-1",
          assetIds: [assetId],
        }),
      ),
    );
    expect(error).toMatchObject({
      _tag: "HostOperationError",
      operation: "odt_mcp_bridge.read_task_assets",
      message: "Task asset content does not match its registry entry.",
      details: {
        taskId: "task-1",
        assetIds: [assetId],
        failedPhase: "validate_registered_byte_size",
      },
    });
  });

  test("returns an actionable validation error for an oversized asset batch", async () => {
    const assetId = "28cb7c3d-5ec4-47e8-bffe-090223eae3b7";
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createTaskServiceTestDouble({
        findTask: () => Effect.succeed(taskCard()),
      }),
      taskAssetReadService: {
        read: () => Effect.succeed(null),
        readBatch: () =>
          Effect.succeed({
            kind: "too_large",
            requestedBytes: 20 * 1024 * 1024 + 1,
            maxBytes: 20 * 1024 * 1024,
          }),
      },
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        service.invoke("odt_read_task_assets", {
          workspaceId: "repo",
          taskId: "task-1",
          assetIds: [assetId],
        }),
      ),
    );
    expect(error).toMatchObject({
      _tag: "HostValidationError",
      field: "assetIds",
      message: "Requested task description assets exceed the per-call byte limit.",
      details: {
        field: "assetIds",
        taskId: "task-1",
        requestedBytes: 20 * 1024 * 1024 + 1,
        maxBytes: 20 * 1024 * 1024,
      },
    });
  });
  test("sets a spec through repo-scoped task service calls", async () => {
    const calls: unknown[] = [];
    let currentTask = taskCard();
    const taskService = createTaskServiceTestDouble({
      findTask: ({ taskId }) => Effect.succeed(taskId === currentTask.id ? currentTask : null),
      listTaskReferences: () => Effect.succeed([{ id: currentTask.id, title: currentTask.title }]),
      listTaskArtifacts: () =>
        Effect.succeed({
          artifacts: [workflowArtifact(currentTask.id, "spec")],
          canManageFree: true,
        }),
      workflowArtifactSave(input: Parameters<OdtTaskService["workflowArtifactSave"]>[0]) {
        return Effect.tryPromise({
          try: async () => {
            calls.push({ type: "save", input });
            currentTask = taskCard({
              status: "spec_ready",
              artifactSummary: {
                spec: { present: true },
                plan: { present: false },
                qaReport: { present: false },
              },
              updatedAt: "2026-05-10T10:01:00.000Z",
            });
            return {
              artifact: { markdown: "## Spec", updatedAt: "2026-05-10T10:01:00.000Z", revision: 1 },
              changes: { taskIds: ["task-1"], removedTaskIds: [] },
            };
          },
          catch: (cause) =>
            new HostOperationError({
              operation: "test.effect",
              message: cause instanceof Error ? cause.message : String(cause),
              cause: cause,
            }),
        });
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    await expect(
      Effect.runPromise(
        service.invoke("odt_set_task_artifact", {
          workspaceId: "repo",
          taskId: "Add bridge",
          code: "spec",
          content: "## Spec",
        }),
      ),
    ).resolves.toEqual({
      artifact: {
        taskId: "task-1",
        code: "spec",
        classification: "workflow",
        name: "Specification",
        mediaType: "text/markdown",
        revision: 1,
        updatedAt: "2026-05-10T10:01:00.000Z",
      },
    });
    expect(calls).toEqual([
      {
        type: "save",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          code: "spec",
          markdown: "## Spec",
          submit: true,
          sourceTool: "odt_set_task_artifact",
          updatedBy: "user",
        },
      },
    ]);
  });
  test("uses the task facade to publish one event for MCP artifact and create mutations", async () => {
    const events: Array<{ kind: "created" | "updated"; taskIds: string[] }> = [];
    const baseTaskService = createTaskServiceWithMutationProgressTestDouble({
      findTask: () => Effect.succeed(taskCard()),
      listTaskArtifacts: () =>
        Effect.succeed({ artifacts: [workflowArtifact("task-1", "spec")], canManageFree: true }),
      createTask: () => Effect.succeed(taskCard({ id: "task-new", title: "New task" })),
      listTasks: () => Effect.succeed([taskCard()]),
      workflowArtifactSave: () =>
        Effect.succeed({
          artifact: { markdown: "## Spec", revision: 1, updatedAt: "2026-07-22T00:00:00.000Z" },
          changes: { taskIds: ["task-1"], removedTaskIds: [] },
        }),
    });
    const taskSyncService: Pick<
      TaskSyncService,
      | "runStatusMutation"
      | "publishExternalTaskCreated"
      | "publishTasksUpdated"
      | "syncRepoPullRequests"
      | "runMutation"
      | "runCleanup"
    > = {
      runMutation: (_scope, mutation) => mutation,
      runCleanup: (_scope, cleanup) => cleanup,
      runStatusMutation: (_repoPath, _operation, mutation, afterCommit) =>
        collectTaskStatusChanges(mutation).pipe(Effect.flatMap(afterCommit)),
      publishExternalTaskCreated(_repoPath, taskSnapshot) {
        return Effect.sync(() => {
          events.push({ kind: "created", taskIds: [taskSnapshot.id] });
        });
      },
      publishTasksUpdated(_repoPath, changes) {
        return Effect.sync(() => {
          events.push({ kind: "updated", taskIds: changes.taskIds });
          return { epoch: "11111111-1111-4111-8111-111111111111", sequence: 1 };
        });
      },
      syncRepoPullRequests() {
        return Effect.succeed({ ran: true, changedTaskIds: [], autoCloseFailures: [] });
      },
    };
    const service = createOdtMcpBridgeServiceForTest({
      taskService: createEventPublishingTaskService({
        taskService: baseTaskService,
        taskSyncService,
      }),
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    await Effect.runPromise(
      service.invoke("odt_set_task_artifact", {
        workspaceId: "repo",
        taskId: "task-1",
        code: "spec",
        content: "## Spec",
      }),
    );
    await Effect.runPromise(
      service.invoke("odt_create_task", {
        workspaceId: "repo",
        title: "New task",
        issueType: "task",
        priority: 2,
        description: "Created by MCP",
        labels: [],
      }),
    );

    expect(events).toEqual([
      { kind: "updated", taskIds: ["task-1"] },
      { kind: "created", taskIds: ["task-new"] },
    ]);
  });
  test("returns current workflow metadata after a plan submission", async () => {
    const current = taskCard({ id: "feature-1", issueType: "feature", status: "ready_for_dev" });
    const taskService = createTaskServiceTestDouble({
      findTask: () => Effect.succeed(current),
      listTaskArtifacts: () =>
        Effect.succeed({
          artifacts: [workflowArtifact(current.id, "plan", 2)],
          canManageFree: true,
        }),
      workflowArtifactSave: () =>
        Effect.succeed({
          artifact: {
            markdown: "# Plan",
            revision: 2,
            updatedAt: "2026-07-22T00:00:00.000Z",
          },
          changes: { taskIds: ["feature-1"], removedTaskIds: [] },
        }),
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const result = await Effect.runPromise(
      service.invoke("odt_set_task_artifact", {
        workspaceId: "repo",
        taskId: "feature-1",
        code: "plan",
        content: "# Plan",
      }),
    );

    expect(result).toEqual({
      artifact: {
        taskId: "feature-1",
        code: "plan",
        classification: "workflow",
        name: "Implementation Plan",
        mediaType: "text/markdown",
        revision: 2,
        updatedAt: "2026-07-22T00:00:00.000Z",
      },
    });
  });
  test("creates through the host-owned task service facade", async () => {
    const taskService = createTaskServiceTestDouble({
      createTask(input: CreateTaskUseCaseInput) {
        return Effect.tryPromise({
          try: async () => {
            expect(input).toEqual({
              workspaceId: "repo",
              task: {
                title: "New task",
                issueType: "task",
                priority: 2,
                description: "Created by MCP",
                labels: ["mcp"],
              },
            });
            return taskCard({ id: "task-new", title: "New task", description: "Created by MCP" });
          },
          catch: (cause) =>
            new HostOperationError({
              operation: "test.effect",
              message: cause instanceof Error ? cause.message : String(cause),
              cause: cause,
            }),
        });
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    const created = await Effect.runPromise(
      service.invoke("odt_create_task", {
        workspaceId: "repo",
        title: "New task",
        issueType: "task",
        priority: 2,
        description: "Created by MCP",
        labels: ["mcp"],
      }),
    );
    expect(created).toMatchObject({ task: { id: "task-new", title: "New task" } });
    expect(created).not.toHaveProperty("task.description");
  });
  test("returns the task service search page and exact count", async () => {
    const taskService = createTaskServiceTestDouble({
      searchTasks(input) {
        expect(input).toEqual({ workspaceId: "repo", limit: 2 });
        return Effect.succeed({
          tasks: [taskCard({ id: "recent-progress" }), taskCard({ id: "open-newer" })],
          totalCount: 4,
        });
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    const page = await Effect.runPromise(
      service.invoke("odt_search_tasks", { workspaceId: "repo", limit: 2 }),
    );
    expect(page).toMatchObject({
      results: [{ task: { id: "recent-progress" } }, { task: { id: "open-newer" } }],
      limit: 2,
      totalCount: 4,
      hasMore: true,
    });
    expect(page).not.toHaveProperty("results.0.task.description");
    expect(page).not.toHaveProperty("results.1.task.description");
  });
  test("links pull requests through the task service provider lookup path", async () => {
    let currentTask = taskCard({ status: "human_review" });
    const linkPullRequestCalls: unknown[] = [];
    const taskService = createTaskServiceTestDouble({
      findTask: () => Effect.succeed(currentTask),
      linkPullRequest(input: Parameters<OdtTaskService["linkPullRequest"]>[0]) {
        return Effect.sync(() => {
          linkPullRequestCalls.push(input);
          currentTask = taskCard({ status: "human_review" });
          return {
            providerId: "github",
            number: 42,
            url: "https://github.com/open/ducktor/pull/42",
            state: "open",
            createdAt: "2026-05-10T10:02:00.000Z",
            updatedAt: "2026-05-10T10:02:00.000Z",
          };
        });
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });
    const linked = await Effect.runPromise(
      service.invoke("odt_set_pull_request", {
        workspaceId: "repo",
        taskId: "task-1",
        number: 42,
      }),
    );
    expect(linked).toMatchObject({
      pullRequest: {
        providerId: "github",
        number: 42,
        url: "https://github.com/open/ducktor/pull/42",
        state: "open",
      },
    });
    expect(linked).not.toHaveProperty("task.description");
    expect(linkPullRequestCalls).toEqual([
      {
        workspaceId: "repo",
        taskId: "task-1",
        number: 42,
      },
    ]);
  });

  test("updates only the present task fields through the host update path", async () => {
    const updateCalls: unknown[] = [];
    const current = taskCard({
      title: "Add bridge",
      description: "Wire the bridge",
      priority: 2,
      issueType: "feature",
      labels: ["mcp"],
    });
    const taskService = createTaskServiceTestDouble({
      findTask: () => Effect.succeed(current),
      updateTask(input: Parameters<OdtTaskService["updateTask"]>[0]) {
        updateCalls.push(input);
        return Effect.succeed({
          ...current,
          title: input.patch.title ?? current.title,
          updatedAt: "2026-05-10T11:00:00.000Z",
        });
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const result = await Effect.runPromise(
      service.invoke("odt_update_task", {
        workspaceId: "repo",
        taskId: "task-1",
        title: "  Updated title  ",
      }),
    );

    expect(updateCalls).toEqual([
      {
        workspaceId: "repo",
        taskId: "task-1",
        patch: { title: "Updated title" },
      },
    ]);
    expect(result).toMatchObject({
      task: { id: "task-1", title: "Updated title" },
    });
    expect(result).not.toHaveProperty("task.description");
  });

  test("skips the host update when a patch repeats the stored task values", async () => {
    let updateCalls = 0;
    const current = taskCard({
      title: "Add bridge",
      description: "",
      priority: 2,
      issueType: "feature",
      labels: ["backend", "ui"],
    });
    const taskService = createTaskServiceTestDouble({
      findTask: () => Effect.succeed(current),
      updateTask() {
        updateCalls += 1;
        return Effect.succeed(current);
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const result = await Effect.runPromise(
      service.invoke("odt_update_task", {
        workspaceId: "repo",
        taskId: "task-1",
        title: "Add bridge",
        description: "",
        labels: [" backend ", "backend", "ui"],
      }),
    );

    expect(updateCalls).toBe(0);
    expect(result).toMatchObject({
      task: { id: "task-1", title: "Add bridge", labels: ["backend", "ui"] },
    });
  });

  test("returns the unchanged task when no editable field is present", async () => {
    let updateCalls = 0;
    const current = taskCard();
    const taskService = createTaskServiceTestDouble({
      findTask: () => Effect.succeed(current),
      updateTask() {
        updateCalls += 1;
        return Effect.succeed(current);
      },
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    const result = await Effect.runPromise(
      service.invoke("odt_update_task", {
        workspaceId: "repo",
        taskId: "task-1",
      }),
    );

    expect(updateCalls).toBe(0);
    expect(result).toMatchObject({
      task: { id: "task-1", title: current.title, updatedAt: current.updatedAt },
    });
  });

  test("returns task description in odt_read_task for populated and empty tasks", async () => {
    const tasks = new Map<string, TaskCard>([
      ["task-full", taskCard({ id: "task-full", description: "Detailed specification." })],
      ["task-empty", taskCard({ id: "task-empty", description: "" })],
    ]);
    const taskService = createTaskServiceTestDouble({
      findTask: ({ taskId }) => Effect.succeed(tasks.get(taskId) ?? null),
      listTaskArtifacts: () => Effect.succeed({ artifacts: [], canManageFree: true }),
    });
    const service = createOdtMcpBridgeServiceForTest({
      taskService,
      workspaceSettingsService: createWorkspaceSettingsService(),
    });

    await expect(
      Effect.runPromise(
        service.invoke("odt_read_task", { workspaceId: "repo", taskId: "task-full" }),
      ),
    ).resolves.toMatchObject({
      task: { id: "task-full", description: "Detailed specification.", artifacts: [] },
    });
    await expect(
      Effect.runPromise(
        service.invoke("odt_read_task", { workspaceId: "repo", taskId: "task-empty" }),
      ),
    ).resolves.toMatchObject({
      task: { id: "task-empty", description: "", artifacts: [] },
    });
  });
});
