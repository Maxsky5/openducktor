import { runnersForDisplay } from "@openducktor/core";
import { runnerBlockReason } from "@openducktor/frontend-core/connection/runner-selection";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { describe, expect, test } from "bun:test";
import type {
  AgentSessionRecord,
  RunnersListResult,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import {
  chatFeedbackTarget,
  checkoutUnavailable,
  findChatRecord,
  type OwnerRead,
  pickFeedbackBuilder,
  resolveChatOwner,
  resolveTaskOwner,
  taskFeedbackTarget,
} from "./work-owner-model";
import {
  readWorkOwnerRef,
  toWorkOwnerParams,
  type WorkOwnerRef,
  workOwnerRefKey,
} from "./work-owner-params";
import { agentSessionRecordFixture } from "@openducktor/frontend-core/test-support/agent-session-record-fixture";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";

const workspace: WorkspaceRecord = {
  workspaceId: "ws-1",
  workspaceName: "Repo",
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkouts: testWorkspaceRecordCheckouts("/repos/repo"),
};

// SAFETY: The resolution reads only the ID and title of a task.
const task = { id: "task-1", title: "Fix the parser" } as TaskCard;

const record: WorkspaceSession = workspaceSessionRecord("chat-1", {
  runtimeKind: "opencode",
  externalSessionId: "ext-1",
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: "/repos/repo/.worktrees/chat",
    branchName: "chat",
    worktreeState: "present",
  },
  generatedTitle: "Parser chat",
});

const ready = <Data>(data: Data): OwnerRead<Data> => ({ data, error: null, isPending: false });
const loading = <Data>(): OwnerRead<Data> => ({ data: undefined, error: null, isPending: true });
const failed = <Data>(message: string): OwnerRead<Data> => ({
  data: undefined,
  error: new Error(message),
  isPending: false,
});

const session = (externalSessionId: string, overrides: Partial<AgentSessionRecord> = {}) =>
  agentSessionRecordFixture(externalSessionId, {
    workingDirectory: "/repos/repo/.worktrees/task-1",
    ...overrides,
  });

describe("work owner params", () => {
  test("reads a task owner and a chat owner from route params", () => {
    expect(readWorkOwnerRef({ workspaceId: "ws-1", taskId: "task-1" })).toEqual({
      kind: "task",
      workspaceId: "ws-1",
      taskId: "task-1",
    });
    const chat = readWorkOwnerRef({
      workspaceId: "ws-1",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "ext-1",
      runtimeKind: "opencode",
      workingDirectory: "/repos/repo",
    });
    expect(chat?.kind).toBe("chat");
    if (chat)
      expect(toWorkOwnerParams(chat)).toEqual({
        workspaceId: "ws-1",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "ext-1",
        runtimeKind: "opencode",
        workingDirectory: "/repos/repo",
      });
  });

  test("rejects params that name neither a task nor a full chat identity", () => {
    expect(readWorkOwnerRef({ taskId: "task-1" })).toBeNull();
    expect(readWorkOwnerRef({ workspaceId: "ws-1", externalSessionId: "ext-1" })).toBeNull();
    expect(
      readWorkOwnerRef({
        workspaceId: "ws-1",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "ext-1",
        runtimeKind: "unknown-runtime",
        workingDirectory: "/repos/repo",
      }),
    ).toBeNull();
    expect(readWorkOwnerRef({ workspaceId: " ", taskId: "task-1" })).toBeNull();
    expect(readWorkOwnerRef({ workspaceId: ["ws-1", "ws-2"], taskId: ["task-1"] })?.kind).toBe(
      "task",
    );
  });

  test("gives each owner its own key", () => {
    const first = workOwnerRefKey({ kind: "task", workspaceId: "ws-1", taskId: "task-1" });
    const second = workOwnerRefKey({ kind: "task", workspaceId: "ws-2", taskId: "task-1" });
    expect(first).not.toBe(second);
  });
});

describe("task owner resolution", () => {
  const ref = { kind: "task" as const, workspaceId: "ws-1", taskId: "task-1" };

  test("waits for the workspaces, then the tasks", () => {
    expect(resolveTaskOwner(ref, loading(), loading()).status).toBe("loading");
    expect(resolveTaskOwner(ref, ready([workspace]), loading())).toEqual({
      status: "loading",
      label: "Loading the task",
    });
  });

  test("resolves the workspace, the task, and its comment owner", () => {
    expect(resolveTaskOwner(ref, ready([workspace]), ready([task]))).toEqual({
      status: "ready",
      owner: {
        workspace,
        task,
        commentOwner: { kind: "task", workspaceId: "ws-1", taskId: "task-1" },
      },
    });
  });

  test("tells why the owner cannot resolve", () => {
    expect(resolveTaskOwner(ref, ready([]), ready([task]))).toMatchObject({
      status: "error",
      title: "Workspace Not Open",
    });
    expect(resolveTaskOwner(ref, ready([workspace]), ready([]))).toMatchObject({
      status: "error",
      title: "Task Not Found",
    });
    expect(resolveTaskOwner(ref, failed("Host offline."), loading())).toMatchObject({
      status: "error",
      message: "Host offline.",
      canRetry: true,
    });
  });
});

describe("chat owner resolution", () => {
  const ref: Extract<WorkOwnerRef, { kind: "chat" }> = {
    kind: "chat",
    workspaceId: "ws-1",
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "ext-1",
    runtimeKind: "opencode",
    workingDirectory: "/repos/repo/.worktrees/chat",
  };

  test("finds the saved chat of the runtime session in its working directory", () => {
    expect(findChatRecord([record], ref)).toBe(record);
    expect(findChatRecord([record], { ...ref, workingDirectory: `${ref.workingDirectory}/` })).toBe(
      record,
    );
    expect(findChatRecord([record], { ...ref, runtimeKind: "codex" })).toBeNull();
    expect(findChatRecord([record], { ...ref, workingDirectory: "/repos/repo" })).toBeNull();
    expect(findChatRecord(undefined, ref)).toBeNull();
  });

  test("resolves the chat comment owner from the saved chat ID", () => {
    const resolution = resolveChatOwner(ref, ready([workspace]), ready([record]));
    expect(resolution.status === "ready" ? resolution.owner.commentOwner : null).toEqual({
      kind: "workspace_session",
      workspaceId: "ws-1",
      sessionId: "chat-1",
    });
    expect(resolveChatOwner(ref, ready([workspace]), ready([]))).toMatchObject({
      status: "error",
      title: "Session Not Found",
    });
  });

  test("sends chat feedback to the chat session itself", () => {
    expect(chatFeedbackTarget(ref)).toEqual({
      session: {
        workspaceId: "ws-1",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "ext-1",
        runtimeKind: "opencode",
        workingDirectory: "/repos/repo/.worktrees/chat",
      },
      blockedReason: null,
      retry: null,
    });
  });
});

describe("repository folder of an owner", () => {
  const unlinked = { workspaceId: "ws-1", workspaceName: "Repo", checkouts: [] };
  // The host keeps the link of a runner without its folder while the runner cannot report it.
  const linked = {
    workspaceId: "ws-1",
    workspaceName: "Repo",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: null }],
  };
  const runnerOf = (
    status: RunnersListResult["runners"][number]["status"],
    checkouts: WorkspaceRecord["checkouts"],
    workspaceId = "ws-1",
    capabilities?: string[],
  ) => {
    const list = testRunnersList();
    const display = runnersForDisplay({
      ...list,
      runners: [
        {
          ...list.runners[0]!,
          displayName: "Laptop B",
          status,
          ...(capabilities && { capabilities }),
        },
      ],
    });
    return {
      runnerId: TEST_RUNNER_ID,
      runner: display.runners[0]!,
      reason: runnerBlockReason(display, TEST_RUNNER_ID, { workspaceId, checkouts }),
      isPending: false,
    };
  };

  test("names the linked runner that is not online", () => {
    const offline = runnerOf("offline", linked.checkouts);
    expect(checkoutUnavailable(linked, offline)).toEqual({
      status: "error",
      title: "Laptop B is offline",
      message: "Reconnect the runner to open this view.",
      canRetry: false,
      offlineRunner: offline.runner,
    });
    expect(checkoutUnavailable(linked, runnerOf("recovering", linked.checkouts))).toEqual({
      status: "error",
      title: "Repository Folder Unavailable",
      message: "Laptop B is recovering. Wait for session recovery to finish.",
      canRetry: false,
    });
  });

  test("asks to check a folder that an online runner does not report", () => {
    expect(checkoutUnavailable(linked, runnerOf("online", linked.checkouts))).toEqual({
      status: "error",
      title: "Repository Folder Unavailable",
      message: "Check the repository folder on Laptop B under Runners.",
      canRetry: true,
    });
  });

  test("asks for a repository folder only without a link", () => {
    expect(checkoutUnavailable(unlinked, runnerOf("offline", []))).toMatchObject({
      status: "error",
      title: "Repository Folder Missing",
      canRetry: true,
    });
  });

  test("names the runner that blocks No project, and never a repository folder", () => {
    const noProject = UNUSED_NO_PROJECT_WORKSPACE;
    const { workspaceId } = noProject;
    expect(checkoutUnavailable(noProject, runnerOf("offline", [], workspaceId))).toMatchObject({
      title: "Laptop B is offline",
      canRetry: false,
    });
    expect(checkoutUnavailable(noProject, runnerOf("online", [], workspaceId, []))).toMatchObject({
      title: "Runner Unavailable",
      message: "Update OpenDucktor on Laptop B to use No project there.",
    });
  });

  test("waits for the runners before it names a problem", () => {
    expect(
      checkoutUnavailable(linked, {
        runnerId: TEST_RUNNER_ID,
        runner: undefined,
        reason: "Loading runners…",
        isPending: true,
      }),
    ).toEqual({ status: "loading", label: "Loading the runner" });
  });
});

describe("task feedback target", () => {
  const worktree = "/repos/repo/.worktrees/task-1";
  const buildRole = specPlanBuildWorkflow.roles.find(({ id }) => id === "build")!;

  test("picks the latest Builder in the task worktree", () => {
    const sessions = [
      session("old", { lastActivityAt: 10 }),
      session("new", { lastActivityAt: 30 }),
      session("elsewhere", { lastActivityAt: 50, workingDirectory: "/repos/repo" }),
      session("planner", { lastActivityAt: 90, role: "planner" }),
    ];
    expect(pickFeedbackBuilder(sessions, `${worktree}/`, "build")?.externalSessionId).toBe("new");
  });

  test("uses the latest Builder when no Builder runs in the worktree", () => {
    const sessions = [
      session("first", { startedAt: "2026-10-01T10:00:00.000Z", workingDirectory: "/a" }),
      session("second", { startedAt: "2026-10-02T10:00:00.000Z", workingDirectory: "/b" }),
    ];
    expect(pickFeedbackBuilder(sessions, worktree, "build")?.externalSessionId).toBe("second");
    expect(pickFeedbackBuilder(sessions, null, "build")?.externalSessionId).toBe("second");
  });

  test("opens the Builder session or tells why it cannot", () => {
    const retry = () => {};
    expect(taskFeedbackTarget("ws-1", ready([session("b1")]), worktree, retry, buildRole)).toEqual({
      session: {
        workspaceId: "ws-1",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "b1",
        runtimeKind: "opencode",
        workingDirectory: worktree,
      },
      blockedReason: null,
      retry: null,
    });
    expect(taskFeedbackTarget("ws-1", ready([]), worktree, retry, buildRole)).toEqual({
      session: null,
      blockedReason: "Start the Builder for this task, then send the feedback.",
      retry: null,
    });
    expect(taskFeedbackTarget("ws-1", loading(), worktree, retry, buildRole)).toEqual({
      session: null,
      blockedReason: "Loading the task sessions.",
      retry: null,
    });
  });

  test("offers a retry after the session list read fails", () => {
    const retry = () => {};
    expect(taskFeedbackTarget("ws-1", failed("Read failed."), worktree, retry, buildRole)).toEqual({
      session: null,
      blockedReason: "Could not load the task sessions: Read failed.",
      retry,
    });
  });
});
