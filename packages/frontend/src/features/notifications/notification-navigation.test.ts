import { describe, expect, mock, test } from "bun:test";
import type { NotificationNavigationTarget } from "@openducktor/contracts";
import {
  addNotificationAttention,
  findNotificationAttentionTarget,
  navigateToNotificationTarget,
  type NotificationNavigationDependencies,
  notificationTargetReplacesContent,
  openNotificationTarget,
} from "./notification-navigation-logic";
import { createTaskCardFixture } from "@/test-utils/shared-test-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { agentSessionRecordFixture } from "@openducktor/frontend-core/test-support/agent-session-record-fixture";

const session = agentSessionRecordFixture("session-1", { runtimeKind: "codex" });

const createDependencies = (
  overrides: Partial<NotificationNavigationDependencies<{ workspaceId: string }>>,
): NotificationNavigationDependencies<{ workspaceId: string }> => ({
  activeWorkspaceId: null,
  workspaces: [],
  selectWorkspace: async () => {},
  loadTasks: async () => [],
  loadTaskSessions: async () => [],
  loadWorkspaceSessions: async () => [],
  navigate: () => {},
  openArchivedSession: () => {},
  openSettings: () => {},
  openProcesses: () => null,
  reportStale: (message) => {
    throw new Error(`Unexpected stale target: ${message}`);
  },
  ...overrides,
});

const target: Extract<NotificationNavigationTarget, { type: "pending_input" }> = {
  type: "pending_input",
  workspaceId: "workspace",
  taskId: "task-1",
  session: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "session-1",
    runtimeKind: "codex",
    workingDirectory: "/repo/worktree",
  },
  inputKind: "permission",
  requestId: "request-1",
};

test("opens test notification settings without workspace or task reads", async () => {
  const openSettings = mock(() => {});
  const loadTasks = mock(async () => []);
  const selectWorkspace = mock(async () => {});
  await navigateToNotificationTarget(
    { type: "notification_settings" },
    createDependencies({
      workspaces: [],
      openSettings,
      loadTasks,
      selectWorkspace,
    }),
  );
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(loadTasks).not.toHaveBeenCalled();
  expect(selectWorkspace).not.toHaveBeenCalled();
});

test.each([
  ["opens the Processes view", null, []],
  ["tells why the Processes view cannot open", "Runner offline.", ["Runner offline."]],
])("%s without a change of the content", async (_name, reason, expected) => {
  const openProcesses = mock(() => reason);
  const stale: string[] = [];
  const selectWorkspace = mock(async () => {});
  await navigateToNotificationTarget(
    { type: "processes" },
    createDependencies({
      openProcesses,
      selectWorkspace,
      reportStale: (message) => void stale.push(message),
    }),
  );
  expect(openProcesses).toHaveBeenCalledTimes(1);
  expect(stale).toEqual(expected);
  expect(selectWorkspace).not.toHaveBeenCalled();
  expect(notificationTargetReplacesContent({ type: "processes" }, "one", "task")).toBe(false);
});

describe("notification navigation", () => {
  test("opens the workspace that the target names", async () => {
    const selected: string[] = [];
    const reads: unknown[] = [];
    const stale: string[] = [];
    const navigated: string[] = [];
    await navigateToNotificationTarget(
      { type: "kanban_task", workspaceId: "two", taskId: "same-task" },
      createDependencies({
        workspaces: [{ workspaceId: "one" }, { workspaceId: "two" }],
        selectWorkspace: async (id) => {
          selected.push(id);
        },
        loadTasks: async (scope) => {
          reads.push(scope);
          return [createTaskCardFixture({ id: "same-task" })];
        },
        navigate: (href) => {
          navigated.push(href);
        },
        reportStale: (message) => {
          stale.push(message);
        },
      }),
    );
    expect(stale).toEqual([]);
    expect(selected).toEqual(["two"]);
    expect(reads).toEqual([{ workspaceId: "two" }]);
    expect(navigated).toHaveLength(1);
  });
  test("adds only transient attention keys to the Agent Studio URL", () => {
    const href = addNotificationAttention(
      "/sessions?kind=task&task=task-1&session=session-1&agent=build",
      target,
    );
    expect(href).toBe(
      "/sessions?kind=task&task=task-1&session=session-1&agent=build&attention=permission&attentionId=request-1",
    );
    expect(href).not.toContain("runtimeKind");
    expect(href).not.toContain("workingDirectory");
  });

  test("reports a taskless session target without routing to Agent Studio", async () => {
    const calls: string[] = [];
    const navigate = mock(() => calls.push("navigate"));
    const selectWorkspace = mock(async () => {
      calls.push("select-workspace");
    });
    const loadTasks = mock(async () => []);
    const reportStale = mock((message: string) => {
      calls.push("report-stale");
      expect(message).toBe("The exact Workspace Session is no longer available.");
    });

    await navigateToNotificationTarget(
      {
        type: "agent_session",
        workspaceId: "workspace-repo",
        session: target.session,
      },
      createDependencies({
        activeWorkspaceId: "workspace-other",
        workspaces: [{ workspaceId: "workspace-repo" }],
        selectWorkspace,
        loadTasks,
        navigate,
        reportStale,
      }),
    );

    expect(calls).toEqual(["select-workspace", "report-stale"]);
    expect(loadTasks).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  test("loads task data while workspace selection is pending", async () => {
    let finishSelection: (() => void) | undefined;
    const selectWorkspace = mock(
      () =>
        new Promise<void>((resolve) => {
          finishSelection = resolve;
        }),
    );
    const loadTasks = mock(async () => [
      createTaskCardFixture({ id: "task-1", status: "ready_for_dev" }),
    ]);
    const navigate = mock(() => {});

    const navigation = navigateToNotificationTarget(
      {
        type: "agent_studio_task",
        workspaceId: "workspace-repo",
        taskId: "task-1",
        preferredRole: "build",
      },
      createDependencies({
        activeWorkspaceId: "workspace-other",
        workspaces: [{ workspaceId: "workspace-repo" }],
        selectWorkspace,
        loadTasks,
        navigate,
        reportStale: mock(() => {}),
      }),
    );

    await Promise.resolve();
    expect(selectWorkspace).toHaveBeenCalledWith("workspace-repo");
    expect(loadTasks).toHaveBeenCalledWith({ workspaceId: "workspace-repo" });
    expect(navigate).not.toHaveBeenCalled();

    finishSelection?.();
    await navigation;

    expect(navigate).toHaveBeenCalledWith(
      "/sessions?workspace=workspace-repo&kind=task&task=task-1&agent=build",
    );
  });

  test("matches only the requested error episode", () => {
    const fixture = document.createElement("div");
    fixture.innerHTML = `
      <article data-notification-attention-kind="error" data-notification-attention-id="error-1"></article>
      <article data-notification-attention-kind="error" data-notification-attention-id="error-2"></article>
      <div data-notification-attention-kind="error"></div>
    `;
    document.body.append(fixture);
    try {
      expect(
        findNotificationAttentionTarget(fixture, "error", "error-2")?.dataset
          .notificationAttentionId,
      ).toBe("error-2");
      expect(findNotificationAttentionTarget(fixture, "error", "missing")).toBeNull();
    } finally {
      fixture.remove();
    }
  });
});

test("asks about unsaved edits only when a target replaces the Sessions content", () => {
  const chatTarget: NotificationNavigationTarget = {
    type: "pending_input",
    workspaceId: "alpha",
    session: {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "native",
      runtimeKind: "codex",
      workingDirectory: "/repo",
    },
    inputKind: "question",
    requestId: "request-1",
  };
  const taskTarget: NotificationNavigationTarget = { ...chatTarget, taskId: "task-1" };

  expect(notificationTargetReplacesContent(chatTarget, "alpha", "workspace")).toBe(false);
  expect(notificationTargetReplacesContent(taskTarget, "alpha", "task")).toBe(false);
  expect(notificationTargetReplacesContent(chatTarget, "alpha", "task")).toBe(true);
  expect(notificationTargetReplacesContent(taskTarget, "alpha", "workspace")).toBe(true);
  expect(
    notificationTargetReplacesContent({ ...chatTarget, workspaceId: "beta" }, "alpha", "workspace"),
  ).toBe(true);
  expect(
    notificationTargetReplacesContent(
      { type: "kanban_task", workspaceId: "alpha", taskId: "task-1" },
      "alpha",
      "task",
    ),
  ).toBe(true);
  expect(
    notificationTargetReplacesContent({ ...chatTarget, workspaceId: "beta" }, "alpha", null),
  ).toBe(false);
});

test("opens Archived sessions of the target workspace on the archived session", async () => {
  const navigate = mock(() => {});
  const selectWorkspace = mock(async () => {});
  const openArchivedSession = mock(() => {});
  await navigateToNotificationTarget(
    { type: "archived_workspace_session", workspaceId: "beta", sessionId: "session-1" },
    createDependencies({
      activeWorkspaceId: "alpha",
      workspaces: [{ workspaceId: "alpha" }, { workspaceId: "beta" }],
      selectWorkspace,
      navigate,
      openArchivedSession,
    }),
  );
  expect(selectWorkspace).toHaveBeenCalledWith("beta");
  expect(openArchivedSession).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: "beta" }),
    "session-1",
  );
  expect(navigate).not.toHaveBeenCalled();
  const archived = {
    type: "archived_workspace_session" as const,
    workspaceId: "alpha",
    sessionId: "session-1",
  };
  expect(notificationTargetReplacesContent(archived, "alpha", "workspace")).toBe(false);
  expect(notificationTargetReplacesContent(archived, "beta", "workspace")).toBe(true);
});

test("passes the exact session identity through transient navigation state", async () => {
  const navigate = mock(() => {});
  await navigateToNotificationTarget(
    target,
    createDependencies({
      activeWorkspaceId: "workspace",
      workspaces: [{ workspaceId: "workspace" }],
      loadTasks: async () => [createTaskCardFixture({ id: "task-1" })],
      loadTaskSessions: async () => [{ ...session, runtimeKind: "opencode" }, session],
      navigate,
    }),
  );
  expect(navigate).toHaveBeenCalledWith(
    "/sessions?workspace=workspace&kind=task&task=task-1&session=session-1&agent=build&attention=permission&attentionId=request-1",
    { state: { notificationTarget: target } },
  );
});

test.each([
  { runtimeKind: "opencode" as const },
  { workingDirectory: "/other" },
  { externalSessionId: "other-session" },
])("never opens another session of the task: %o", async (difference) => {
  const navigate = mock(() => {});
  const reportStale = mock(() => {});
  await navigateToNotificationTarget(
    target,
    createDependencies({
      activeWorkspaceId: "workspace",
      workspaces: [{ workspaceId: "workspace" }],
      loadTasks: async () => [createTaskCardFixture({ id: "task-1" })],
      loadTaskSessions: async () => [{ ...session, ...difference }],
      navigate,
      reportStale,
    }),
  );
  expect(reportStale).toHaveBeenCalledWith("The exact Agent Session is no longer available.");
  expect(navigate).not.toHaveBeenCalled();
});

test.each(["missing", "failed"])(
  "checks a %s notification target before asking to discard edits",
  async (state) => {
    const beforeNavigate = mock(async () => true);
    const selectWorkspace = mock(async () => {});
    const navigate = mock(() => {});
    const reportStale = mock(() => {});
    const reportFailure = mock(() => {});
    const loadTasks = async () => {
      if (state === "failed") throw new Error("Task read failed");
      return [];
    };

    await openNotificationTarget(
      { type: "kanban_task", workspaceId: "new", taskId: "missing" },
      createDependencies({
        activeWorkspaceId: "old",
        workspaces: [{ workspaceId: "new" }],
        beforeNavigate,
        selectWorkspace,
        loadTasks,
        navigate,
        reportStale,
      }),
      reportFailure,
    );

    expect(beforeNavigate).not.toHaveBeenCalled();
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    if (state === "missing") expect(reportStale).toHaveBeenCalledTimes(1);
    else expect(reportFailure).toHaveBeenCalledTimes(1);
  },
);

test("a deleted chat notification cannot clear a dirty preview", async () => {
  const beforeNavigate = mock(async () => true);
  const selectWorkspace = mock(async () => {});
  const reportStale = mock(() => {});
  await navigateToNotificationTarget(
    { type: "agent_session", workspaceId: "new", session: target.session },
    createDependencies({
      activeWorkspaceId: "old",
      workspaces: [{ workspaceId: "new" }],
      beforeNavigate,
      selectWorkspace,
      reportStale,
    }),
  );
  expect(reportStale).toHaveBeenCalledWith("The exact Workspace Session is no longer available.");
  expect(beforeNavigate).not.toHaveBeenCalled();
  expect(selectWorkspace).not.toHaveBeenCalled();
});

test.each(["workspace", "tasks", "sessions"])(
  "reports %s read failures without rejecting the click",
  async (stage) => {
    const reportFailure = mock(() => {});
    const navigate = mock(() => {});
    const fail = async () => {
      throw new Error("Host unavailable");
    };
    await expect(
      openNotificationTarget(
        target,
        createDependencies({
          workspaces: [{ workspaceId: "workspace" }],
          selectWorkspace: stage === "workspace" ? fail : async () => {},
          loadTasks:
            stage === "tasks" ? fail : async () => [createTaskCardFixture({ id: "task-1" })],
          loadTaskSessions: stage === "sessions" ? fail : async () => [session],
          navigate,
          reportStale: () => {},
        }),
        reportFailure,
      ),
    ).resolves.toBeUndefined();
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  },
);

test("a Routine notification opens its session, its archived session, or the Routine", async () => {
  const opened: string[] = [];
  const open = (sessionId?: string) =>
    navigateToNotificationTarget(
      {
        type: "routine",
        workspaceId: "workspace",
        routineId: "routine-1",
        ...(sessionId !== undefined && { sessionId }),
      },
      createDependencies({
        activeWorkspaceId: "workspace",
        workspaces: [{ workspaceId: "workspace" }],
        loadWorkspaceSessions: async (_workspaceId, archived) => [
          workspaceSessionRecord(archived ? "archived" : "active"),
        ],
        navigate: (href) => opened.push(href),
        openArchivedSession: (_workspace, id) => opened.push(`archived:${id}`),
      }),
    );
  await open("active");
  await open("archived");
  await open("gone");
  await open();
  const routine = "/routines?workspace=workspace&routine=routine-1";
  expect(opened).toEqual([
    "/sessions?workspace=workspace&kind=workspace&session=active",
    "archived:archived",
    routine,
    routine,
  ]);
});
