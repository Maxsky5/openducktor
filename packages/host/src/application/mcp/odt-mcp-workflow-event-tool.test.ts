import { createExistingPathsFilesystemTestDouble } from "../../test-support/service-test-doubles";
import { unexpectedSessionTools } from "../../test-support/unexpected-session-tools";
import { BUILTIN_TASK_ASSIGNMENT } from "../tasks/task-workflows";
import { testWorkspaceWorkflows } from "../../test-support/task-workflows";
import { describe, expect, test } from "bun:test";
import type { TaskCard } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import { createTaskWorkflow } from "@openducktor/workflows";
import {
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import { builtinTaskWorkflows, singleTaskWorkflow } from "../../test-support/task-workflows";
import {
  createBuildSettingsConfig,
  createBuildStartGitPort,
  createBuildSystemCommands,
  createBuildWorkspaceSettingsService,
  createTaskService,
  task,
} from "../tasks/test-support/task-workflow-harness";
import { createOdtMcpBridgeService } from "./odt-mcp-bridge-service";
import { managedCallerStubs } from "../../test-support/managed-caller-stubs";

const caller = { runtime: "codex", runtimeSessionId: "native-child" } as const;
const owner = (role: string, taskId = "task-1"): RuntimeSessionOwner => ({
  kind: "task",
  taskId,
  role,
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: "native-root",
});

/** A bridge over a real task service. `transitions` records each store write. */
const setup = (
  status: TaskCard["status"],
  options: {
    owner?: RuntimeSessionOwner;
    beforeWorktreeRemoval?: string[];
    taskWorkflows?: TaskWorkflowResolver;
    issueType?: TaskCard["issueType"];
  } = {},
) => {
  const taskWorkflows = options.taskWorkflows ?? builtinTaskWorkflows;
  let current = task({
    status,
    issueType: options.issueType ?? "task",
    artifactSummary: taskWorkflows.forTask(BUILTIN_TASK_ASSIGNMENT).emptyArtifactSummary(),
  });
  const transitions: unknown[] = [];
  const commands: unknown[] = [];
  const workspaceSettingsService = createBuildWorkspaceSettingsService({
    workspaceId: "repo",
    repoPath: "/repo",
    hooks: { beforeWorktreeRemoval: options.beforeWorktreeRemoval ?? [] },
  });
  const taskService = createTaskService({
    taskWorkflows,
    gitPort: createBuildStartGitPort({ calls: [] }),
    settingsConfig: createBuildSettingsConfig(),
    filesystem: createExistingPathsFilesystemTestDouble(
      new Set(["/repo", "/worktrees/repo/task-1"]),
    ),
    systemCommands: createBuildSystemCommands(commands),
    workspaceSettingsService,
    taskStore: {
      getTask: () => Effect.succeed(current),
      findTask: () => Effect.succeed(current),
      listTasks: () => Effect.succeed([current]),
      transitionTask: (input) => {
        transitions.push(input);
        current = { ...current, status: input.status };
        return Effect.succeed(current);
      },
    },
  });
  const bridge = createOdtMcpBridgeService({
    taskWorkflows,
    workspaceWorkflows: testWorkspaceWorkflows(taskWorkflows),
    browserAgentTools: { runAgentTool: () => Effect.die("Unexpected browser call") },
    browserCallers: { resolve: () => Effect.die("Unexpected browser caller") },
    ...managedCallerStubs(options.owner),
    taskAssetReadService: { readBatch: () => Effect.die("Unexpected task asset read") },
    sessionHtmlPreviews: { publish: () => Effect.die("Unexpected HTML preview publish") },
    sessionTools: unexpectedSessionTools,
    taskService,
    workspaceSettingsService,
  });
  return {
    transitions,
    commands,
    send: (input: { eventId: string; note?: string; caller?: typeof caller }) =>
      Effect.runPromiseExit(
        bridge.invoke("odt_apply_workflow_event", {
          workspaceId: "repo",
          taskId: "task-1",
          ...input,
        }),
      ),
  };
};

const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) throw new Error("Expected the call to fail.");
  return Cause.squash(exit.cause);
};

describe("odt_apply_workflow_event", () => {
  test("a Builder session sends build-blocked and gets its note back", async () => {
    const bridge = setup("in_progress", { owner: owner("build") });

    const exit = await bridge.send({ eventId: "build-blocked", note: " Waiting on API ", caller });

    expect(exit).toEqual(
      Exit.succeed({
        task: expect.objectContaining({ id: "task-1", status: "blocked" }),
        eventId: "build-blocked",
        note: "Waiting on API",
      }),
    );
    if (!Exit.isSuccess(exit)) throw new Error("Expected workflow event to succeed.");
    expect(exit.value).not.toHaveProperty("task.description");
    expect(bridge.transitions).toMatchObject([{ taskId: "task-1", status: "blocked" }]);
  });

  test("a client without a caller can send every agent event", async () => {
    const bridge = setup("blocked");

    const exit = await bridge.send({ eventId: "build-resumed" });

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(bridge.transitions).toMatchObject([{ status: "in_progress" }]);
  });

  test("a session of another role cannot send the event", async () => {
    const bridge = setup("in_progress", { owner: owner("qa") });

    const failure = failureOf(await bridge.send({ eventId: "build-completed", caller }));

    expect(failure).toMatchObject({
      _tag: "TaskPolicyError",
      code: "TASK_POLICY_ERROR",
      message: "The qa role cannot send build-completed. The role has no workflow events.",
    });
    expect(bridge.transitions).toEqual([]);
  });

  test("a task session cannot send events for another task", async () => {
    const bridge = setup("in_progress", { owner: owner("build", "task-2") });

    const failure = failureOf(await bridge.send({ eventId: "build-completed", caller }));

    expect(failure).toMatchObject({
      message: "Managed task sessions can send workflow events only for their own task.",
    });
    expect(bridge.transitions).toEqual([]);
  });

  test("build-blocked requires a note", async () => {
    const bridge = setup("in_progress", { owner: owner("build") });

    const failure = failureOf(await bridge.send({ eventId: "build-blocked", caller }));

    expect(failure).toMatchObject({
      message: "build-blocked requires a note. Say why you send the event.",
    });
    expect(bridge.transitions).toEqual([]);
  });

  test.each(["start-builder", "missing"])("rejects %s, which agents cannot send", async (id) => {
    const bridge = setup("in_progress");

    const failure = failureOf(await bridge.send({ eventId: id }));

    expect(failure).toMatchObject({
      code: "TASK_POLICY_ERROR",
      message: `Task workflow "openducktor-spec-plan-build" has no agent event ${id}. Use an event that your role instructions list.`,
    });
    expect(bridge.transitions).toEqual([]);
  });

  test("a Writer session sends the agent events of a custom workflow", async () => {
    const bridge = setup("writing", {
      owner: owner("writer"),
      issueType: "feature",
      taskWorkflows: singleTaskWorkflow(
        createTaskWorkflow(reviewTaskDefinition(), reviewTaskPromptTemplates, reviewTaskRoles),
      ),
    });

    const paused = await bridge.send({ eventId: "pause-writing", note: "Waiting", caller });
    const resumed = await bridge.send({ eventId: "resume-writing", caller });

    expect(Exit.isSuccess(paused) && Exit.isSuccess(resumed)).toBe(true);
    expect(bridge.transitions).toMatchObject([{ status: "paused" }, { status: "writing" }]);
  });

  test("a plain event that agents may send moves the task through its workflow", async () => {
    const definition = reviewTaskDefinition();
    const accept = definition.events.find(({ id }) => id === "accept-review");
    if (accept) {
      accept.agent = { roles: ["writer"], note: "optional", description: "Accept the review." };
    }
    const bridge = setup("reviewing", {
      owner: owner("writer"),
      issueType: "feature",
      taskWorkflows: singleTaskWorkflow(
        createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles),
      ),
    });

    const exit = await bridge.send({ eventId: "accept-review", caller });

    expect(exit).toEqual(
      Exit.succeed({
        task: expect.objectContaining({ status: "approval" }),
        eventId: "accept-review",
      }),
    );
    expect(bridge.transitions).toMatchObject([
      { status: "approval", cause: { signal: "reviewAccepted", sourceRole: "editor" } },
    ]);
  });

  test("build-completed moves the task without running the before worktree removal script", async () => {
    const bridge = setup("in_progress", {
      owner: owner("build"),
      beforeWorktreeRemoval: ["bun run cleanup"],
    });

    const exit = await bridge.send({ eventId: "build-completed", note: "Done", caller });

    expect(exit).toEqual(
      Exit.succeed({
        task: expect.objectContaining({ status: "ai_review" }),
        eventId: "build-completed",
        note: "Done",
      }),
    );
    expect(bridge.commands).toEqual([]);
    expect(bridge.transitions).toMatchObject([
      { status: "ai_review", cause: { signal: "taskProgressedToAiReview" } },
    ]);
  });
});
