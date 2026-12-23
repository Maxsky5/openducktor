import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import {
  REMOTE_SIDE_CHATS_CAPABILITY,
  type AgentSessionRecord,
  type SideChat,
  type SidebarSessionGrouping,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { WorkspaceSessionLiveFacts } from "../../workspace-activity/workspace-activity-state";
import { sideChatIdentity } from "../side-chat-model";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import { taskQueryKeys } from "../../queries/tasks";
import { workspaceSessionQueryKeys } from "../../queries/workspace-sessions";
import type { SessionNavigationWorkspace } from "./session-navigation-read-model";
import { WorkspaceActivityContext } from "../../workspace-activity/workspace-activity-context";
import {
  createTaskCardFixture,
  createWireTaskCardFixture,
  createWorkspaceActivityObserverStub,
} from "../../test-support/shared-test-fixtures";
import { updateSessionSnooze } from "../../queries/session-snoozes";
import { useSessionNavigationModel } from "./use-session-navigation-model";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckout } from "../../test-support/runner-fixture";

const alpha: SessionNavigationWorkspace = {
  workspaceId: "alpha",
  workspaceName: "Alpha",
  checkout: testWorkspaceRecordCheckout("/alpha"),
  abbreviation: null,
  tileColor: null,
  iconDataUrl: null,
};
const beta: SessionNavigationWorkspace = {
  ...alpha,
  workspaceId: "beta",
  workspaceName: "Beta",
  checkout: testWorkspaceRecordCheckout("/beta"),
};

const record = (
  externalSessionId: string,
  workingDirectory: string,
  startedAt: string,
): AgentSessionRecord => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  role: "build",
  runtimeKind: "codex",
  workingDirectory,
  startedAt,
  selectedModel: null,
});

const chat = (id: string, workingDirectory: string, updatedAt: number): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id,
  runtimeKind: "codex",
  externalSessionId: `native-${id}`,
  executionTarget: { kind: "local_repo_root", workingDirectory },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: `Chat ${id}`,
  manualTitle: null,
  targetBranch: null,
  createdAt: updatedAt,
  lastActivityAt: updatedAt,
  updatedAt,
  archivedAt: null,
});

const facts = (overrides: Partial<WorkspaceSessionLiveFacts>): WorkspaceSessionLiveFacts => ({
  activityState: "idle",
  waitingOnBackground: false,
  pendingQuestion: false,
  pendingPermission: false,
  pendingInputs: new Set(),
  fault: null,
  statusUnavailableReason: null,
  ...overrides,
});

test("joins session sources across workspaces and changes grouping without more reads", async () => {
  const tasksByWorkspace = new Map([
    [
      "alpha",
      [createWireTaskCardFixture({ id: "blocked", title: "Resolve CI", status: "blocked" })],
    ],
    [
      "beta",
      [
        createWireTaskCardFixture({ id: "build", title: "Keep background", status: "in_progress" }),
        createWireTaskCardFixture({ id: "closed", title: "Removed worktree", status: "closed" }),
      ],
    ],
  ]);
  const sessionsByTask = new Map([
    [
      "blocked",
      [
        {
          ...record("older", "/alpha", "2026-09-28T08:00:00.000Z"),
          lastActivityAt: Date.parse("2026-09-30T09:00:00.000Z"),
        },
        {
          ...record("latest", "/alpha", "2026-09-29T08:00:00.000Z"),
          lastActivityAt: Date.parse("2026-09-30T09:00:00.000Z"),
        },
      ],
    ],
    ["build", [record("beta-build", "/beta", "2026-09-30T06:00:00.000Z")]],
  ]);
  const readHistory = mock(async () => []);
  const readSessions = mock(
    async (_workspace: import("@openducktor/contracts").WorkspaceRef, taskIds: string[]) => {
      if (taskIds.includes("closed")) throw new Error("The closed task's worktree was removed.");
      return taskIds.map((taskId) => ({ taskId, agentSessions: sessionsByTask.get(taskId) ?? [] }));
    },
  );
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async (workspace) => tasksByWorkspace.get(workspace.workspaceId) ?? [],
      agentSessionsListForTasks: readSessions,
      workspaceSessionListActive: async (workspaceId) =>
        workspaceId === "alpha"
          ? [chat("running", "/alpha", Date.parse("2026-09-30T07:00:00.000Z"))]
          : [chat("quiet", "/beta", Date.parse("2026-09-30T10:00:00.000Z"))],
      agentRuntimeLoadSessionHistory: readHistory,
    },
  });
  const alphaKey = (externalSessionId: string) =>
    agentSessionIdentityKey({
      runnerId: TEST_RUNNER_ID,
      externalSessionId,
      runtimeKind: "codex",
      workingDirectory: "/alpha",
    });
  const observer = createWorkspaceActivityObserverStub(
    {},
    {
      alpha: {
        kind: "ready",
        sessions: new Map([
          [alphaKey("latest"), facts({ activityState: "waiting_input", pendingQuestion: true })],
          [alphaKey("native-running"), facts({ activityState: "running" })],
        ]),
        faults: new Map(),
      },
      beta: { kind: "ready", sessions: new Map(), faults: new Map() },
    },
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={observer}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha, beta];

  const { result, rerender } = renderHook(
    (grouping: SidebarSessionGrouping) => useSessionNavigationModel(workspaces, grouping).model,
    { initialProps: "none", wrapper },
  );

  await waitFor(() => {
    expect(result.current.isLoading).toBe(false);
    expect(result.current.entryCount).toBe(5);
    expect(result.current.issues).toEqual([]);
    const recent = result.current.groups[2]?.entries ?? [];
    expect(recent.map((entry) => entry.time.kind)).toEqual(["activity", "activity", "started"]);
  });
  const [needsYou, running, recent] = result.current.groups;
  expect(needsYou?.entries.map((entry) => [entry.title, entry.attention])).toEqual([
    ["Resolve CI", ["question"]],
  ]);
  expect(running?.entries.map((entry) => entry.title)).toEqual(["Chat running"]);
  expect(recent?.entries.map((entry) => entry.title)).toEqual([
    "Chat quiet",
    "Resolve CI",
    "Keep background",
  ]);
  expect(recent?.entries[2]?.time).toEqual({
    kind: "started",
    at: Date.parse("2026-09-30T06:00:00.000Z"),
  });
  expect(readHistory).not.toHaveBeenCalled();
  expect(readSessions.mock.calls.flatMap(([, taskIds]) => taskIds)).not.toContain("closed");
  const sessionReads = readSessions.mock.calls.length;
  rerender("task");
  expect(result.current.entryCount).toBe(4);
  expect(result.current.groups[2]?.entries.map((entry) => entry.title)).toEqual([
    "Chat quiet",
    "Keep background",
  ]);
  rerender("none");
  expect(result.current.entryCount).toBe(5);
  expect(readSessions).toHaveBeenCalledTimes(sessionReads);
  expect(readHistory).not.toHaveBeenCalled();
});

test("reports a failed batch session read and reads it again on retry", async () => {
  let batchReads = 0;
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [createWireTaskCardFixture({ id: "task-1", title: "Retry me" })],
      agentSessionsListForTasks: async (_workspace, taskIds) => {
        batchReads += 1;
        if (batchReads === 1) throw new Error("Session records are locked.");
        return taskIds.map((taskId) => ({
          taskId,
          agentSessions: [record("native", "/alpha", "2026-09-30T06:00:00.000Z")],
        }));
      },
      workspaceSessionListActive: async () => [],
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha];
  const { result } = renderHook(() => useSessionNavigationModel(workspaces, "none"), { wrapper });

  await waitFor(() =>
    expect(result.current.model.issues).toEqual([
      { workspace: alpha, source: "task_sessions", message: "Session records are locked." },
    ]),
  );
  expect(result.current.model.entryCount).toBe(0);

  const [issue] = result.current.model.issues;
  if (!issue) throw new Error("Expected a task session issue.");
  act(() => result.current.retrySource(issue));

  await waitFor(() => expect(result.current.model.entryCount).toBe(1));
  expect(result.current.model.issues).toEqual([]);
  expect(batchReads).toBe(2);
});

test("reports a failed side chat read and keeps cached attention on a failed refresh", async () => {
  const child: SideChat = {
    kind: "workspace_session",
    id: "child",
    readOnly: false,
    used: true,
    record: chat("child", "/alpha", 1),
    parent: { kind: "workspace_session", workspaceId: "alpha", sessionId: "parent" },
  };
  const sideChatsList = mock(async (): Promise<SideChat[]> => [child]);
  sideChatsList.mockRejectedValueOnce(new Error("Side chat read failed."));
  const connection = createTestClientConnection({
    client: {
      tasksList: async () => [],
      workspaceSessionListActive: async () => [chat("parent", "/alpha", 1)],
      sideChatsList,
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
    },
  });
  const observer = createWorkspaceActivityObserverStub(
    {},
    {
      alpha: {
        kind: "ready",
        sessions: new Map([
          [agentSessionIdentityKey(sideChatIdentity(child)), facts({ pendingQuestion: true })],
        ]),
        faults: new Map(),
      },
    },
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={observer}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const { result } = renderHook(() => useSessionNavigationModel([alpha], "none"), { wrapper });
  await waitFor(() =>
    expect(result.current.model.issues).toEqual([
      { workspace: alpha, source: "side_chats", message: "Side chat read failed." },
    ]),
  );
  const [issue] = result.current.model.issues;
  if (!issue) throw new Error("Expected a side chat issue.");
  act(() => result.current.retrySource(issue));
  const attention = () => result.current.model.groups[0]?.entries[0]?.attention;
  await waitFor(() => expect(attention()).toEqual(["question"]));
  expect(result.current.model.issues).toEqual([]);

  sideChatsList.mockRejectedValueOnce(new Error("Side chat refresh failed."));
  await act(() => result.current.refresh("alpha"));
  await waitFor(() =>
    expect(result.current.model.issues).toEqual([
      { ...issue, message: "Side chat refresh failed." },
    ]),
  );
  expect(attention()).toEqual(["question"]);
  await act(() => result.current.refresh(null));
  await waitFor(() => expect(result.current.model.issues).toEqual([]));
});

test("skips side chat reads and refreshes on hosts without the capability", async () => {
  const sideChatsList = mock(async () => []);
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) => capability !== REMOTE_SIDE_CHATS_CAPABILITY,
      client: {
        tasksList: async () => [],
        workspaceSessionListActive: async () => [],
        sideChatsList,
        sessionSnoozesList: async () => [],
        subagentsList: async () => [],
      },
    }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const { result } = renderHook(() => useSessionNavigationModel([alpha], "none"), { wrapper });
  await waitFor(() => expect(result.current.model.isLoading).toBe(false));
  await act(() => result.current.refresh(null));
  expect(result.current.model.issues).toEqual([]);
  expect(sideChatsList).not.toHaveBeenCalled();
});

test("reads the tasks, chats, and task sessions of the refreshed workspaces again", async () => {
  const reads: string[] = [];
  const connection = createTestClientConnection({
    client: {
      sessionSnoozesList: async () => [],
      sideChatsList: async ({ workspaceId }) => {
        reads.push(`side chats ${workspaceId}`);
        return [];
      },
      tasksList: async (workspace) => {
        reads.push(`tasks ${workspace.workspaceId}`);
        return [
          createWireTaskCardFixture({
            id: `task-${workspace.workspaceId}`,
            title: "Task",
          }),
        ];
      },
      agentSessionsListForTasks: async (workspace, taskIds) => {
        reads.push(`task sessions ${workspace.workspaceId}`);
        return taskIds.map((taskId) => ({ taskId, agentSessions: [] }));
      },
      workspaceSessionListActive: async (workspaceId) => {
        reads.push(`chats ${workspaceId}`);
        return [];
      },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha, beta];
  const { result } = renderHook(() => useSessionNavigationModel(workspaces, "none"), { wrapper });
  await waitFor(() =>
    expect(reads.toSorted()).toEqual([
      "chats alpha",
      "chats beta",
      "side chats alpha",
      "side chats beta",
      "task sessions alpha",
      "task sessions beta",
      "tasks alpha",
      "tasks beta",
    ]),
  );

  reads.length = 0;
  await act(() => result.current.refresh("beta"));
  expect(reads.toSorted()).toEqual([
    "chats beta",
    "side chats beta",
    "task sessions beta",
    "tasks beta",
  ]);

  reads.length = 0;
  await act(() => result.current.refresh(null));
  expect(reads.toSorted()).toEqual([
    "chats alpha",
    "chats beta",
    "side chats alpha",
    "side chats beta",
    "task sessions alpha",
    "task sessions beta",
    "tasks alpha",
    "tasks beta",
  ]);
});

test("keeps cached task sessions listed while the batch read of a new task fails", async () => {
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [
        createWireTaskCardFixture({ id: "cached", title: "Cached task" }),
        createWireTaskCardFixture({ id: "new", title: "New task" }),
      ],
      agentSessionsListForTasks: async () => {
        throw new Error("Session records are locked.");
      },
      workspaceSessionListActive: async () => [],
    },
  });
  const { queryClient } = connection;
  queryClient.setQueryData(agentSessionQueryKeys.list({ workspaceId: "alpha" }, "cached"), [
    record("native", "/alpha", "2026-09-30T06:00:00.000Z"),
  ]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha];

  const { result } = renderHook(() => useSessionNavigationModel(workspaces, "none").model, {
    wrapper,
  });

  await waitFor(() =>
    expect(result.current.issues).toEqual([
      { workspace: alpha, source: "task_sessions", message: "Session records are locked." },
    ]),
  );
  expect(
    result.current.groups.flatMap((group) => group.entries.map((entry) => entry.title)),
  ).toEqual(["Cached task"]);
});

test("keeps every unchanged entry and the model of an equal rebuild", async () => {
  const chats = [
    chat("first", "/alpha", Date.parse("2026-09-30T07:00:00.000Z")),
    chat("second", "/alpha", Date.parse("2026-09-30T08:00:00.000Z")),
  ];
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [createWireTaskCardFixture({ id: "build", title: "Build it" })],
      agentSessionsListForTasks: async (
        _workspace: import("@openducktor/contracts").WorkspaceRef,
        taskIds: string[],
      ) =>
        taskIds.map((taskId) => ({
          taskId,
          agentSessions: [record("task-native", "/alpha", "2026-09-30T06:00:00.000Z")],
        })),
      workspaceSessionListActive: async () => chats,
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const { result, rerender } = renderHook(
    (workspaces: SessionNavigationWorkspace[]) =>
      useSessionNavigationModel(workspaces, "none").model,
    { initialProps: [alpha], wrapper },
  );
  await waitFor(() => expect(result.current.entryCount).toBe(3));
  const before = result.current;
  const titlesOf = (model: typeof before) =>
    model.groups.flatMap((group) => group.entries.map((entry) => entry.title));
  expect(titlesOf(before)).toEqual(["Chat second", "Chat first", "Build it"]);

  rerender([{ ...alpha }]);
  expect(result.current).toBe(before);

  act(() => {
    connection.queryClient.setQueryData(workspaceSessionQueryKeys.list("alpha", false), [
      { ...chats[0], manualTitle: "Renamed" },
      chats[1],
    ]);
  });
  await waitFor(() =>
    expect(titlesOf(result.current)).toEqual(["Chat second", "Renamed", "Build it"]),
  );
  const after = result.current;
  const [kept, renamed, task] = after.groups[2]?.entries ?? [];
  const [keptBefore, renamedBefore, taskBefore] = before.groups[2]?.entries ?? [];
  expect(kept).toBe(keptBefore);
  expect(task).toBe(taskBefore);
  expect(renamed).not.toBe(renamedBefore);
  expect(after.groups[0]).toBe(before.groups[0]);
  expect(after.taskBlocks).toBe(before.taskBlocks);
});

test("gives a running chat a new entry when it starts to wait on background tasks", async () => {
  const chats = [chat("server", "/alpha", Date.parse("2026-09-30T07:00:00.000Z"))];
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceSessionListActive: async () => chats,
    },
  });
  const key = agentSessionIdentityKey({
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "native-server",
    runtimeKind: "codex",
    workingDirectory: "/alpha",
  });
  const liveSnapshot = (waitingOnBackground: boolean) => ({
    statesByWorkspaceId: new Map([
      [
        "alpha",
        {
          kind: "ready" as const,
          sessions: new Map([[key, facts({ activityState: "running", waitingOnBackground })]]),
          faults: new Map(),
        },
      ],
    ]),
    sessionRecordsError: null,
  });
  let current = liveSnapshot(false);
  const listeners = new Set<() => void>();
  const observer = {
    ...createWorkspaceActivityObserverStub(),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSessionLiveSnapshot: () => current,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={observer}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const { result } = renderHook(() => useSessionNavigationModel([alpha], "none").model, {
    wrapper,
  });
  await waitFor(() => expect(result.current.groups[1]?.entries).toHaveLength(1));
  const replying = result.current.groups[1]?.entries[0];
  expect(replying?.status).toEqual({ kind: "running" });

  act(() => {
    current = liveSnapshot(true);
    for (const listener of listeners) listener();
  });

  const waiting = result.current.groups[1]?.entries[0];
  expect(waiting).not.toBe(replying);
  expect(waiting?.status).toEqual({ kind: "running", waitingOnBackground: true });
});

test("moves a chat to Snoozed with its snooze when the snooze changes", async () => {
  const chats = [chat("idle", "/alpha", Date.parse("2026-09-30T07:00:00.000Z"))];
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceSessionListActive: async () => chats,
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const { result } = renderHook(() => useSessionNavigationModel([alpha], "none").model, {
    wrapper,
  });
  await waitFor(() => expect(result.current.groups[2]?.entries).toHaveLength(1));
  const chatRef = { kind: "workspace_session" as const, workspaceId: "alpha", sessionId: "idle" };

  act(() =>
    updateSessionSnooze(connection.queryClient, {
      workspaceId: "alpha",
      chat: chatRef,
      snooze: { chat: chatRef, snoozedAt: 1, wakeAt: 2 },
    }),
  );

  // The snoozes read can still run. The change applies when it commits.
  await waitFor(() =>
    expect(result.current.groups[3]?.entries[0]?.snooze).toEqual({ snoozedAt: 1, wakeAt: 2 }),
  );
  expect(result.current.groups[2]?.entries).toEqual([]);
});

test("keeps the draft key when moving workspaces and ignores hidden untouched draft removal", async () => {
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceSessionListActive: async () => [],
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha, beta];
  const draft = connection.drafts.newWorkspaceSessions.createDraft("alpha");

  const { result, rerender } = renderHook<
    ReturnType<typeof useSessionNavigationModel>["model"],
    string | null
  >(
    (includeUntouchedDraftId) =>
      useSessionNavigationModel(workspaces, "none", { includeUntouchedDraftId }).model,
    { initialProps: draft.id, wrapper },
  );

  await waitFor(() => expect(result.current.groups[2]?.entries).toHaveLength(1));
  const beforeMove = result.current.groups[2]?.entries[0];
  expect(beforeMove?.target).toEqual({
    kind: "workspace_session_draft",
    workspaceId: "alpha",
    draftId: draft.id,
  });

  act(() => {
    connection.drafts.newWorkspaceSessions.switchWorkspace(draft.id, "beta");
  });

  const afterMove = result.current.groups[2]?.entries[0];
  expect(afterMove?.key).toBe(beforeMove?.key);
  expect(afterMove?.target).toEqual({
    kind: "workspace_session_draft",
    workspaceId: "beta",
    draftId: draft.id,
  });
  expect(afterMove?.workspace.workspaceId).toBe("beta");

  // Leaving hides the untouched draft; subsequent deletion must not change the model reference.
  rerender(null);
  expect(result.current.groups[2]?.entries).toHaveLength(0);
  const hiddenModel = result.current;

  act(() => {
    const release = connection.drafts.newWorkspaceSessions.attachDraftView(draft.id);
    release();
  });
  await Promise.resolve();

  expect(result.current).toBe(hiddenModel);
});

test("keeps a stable listKey across draft handoff and prunes it after the session leaves the active list", async () => {
  const saved = chat("saved-1", "/alpha", Date.parse("2026-09-30T08:00:00.000Z"));
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      tasksList: async () => [],
      agentSessionsListForTasks: async () => [],
      workspaceSessionListActive: async () => [saved],
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha];
  const { result } = renderHook(() => useSessionNavigationModel(workspaces, "none").model, {
    wrapper,
  });
  await waitFor(() => expect(result.current.groups[2]?.entries).toHaveLength(1));

  let attemptId = "";
  act(() => {
    attemptId = connection.startupAttempts.begin({
      origin: {
        workspaceId: "alpha",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "workspace", draftId: "draft-1" },
      },
      label: "Hello",
      presentation: "inline",
    });
    connection.startupAttempts.setSaved(attemptId, {
      state: "saved",
      target: { kind: "workspace", record: saved },
    });
  });

  const savedEntry = () =>
    result.current.groups
      .flatMap((group) => group.entries)
      .find(
        (entry) =>
          entry.target.kind === "workspace_session" && entry.target.sessionId === "saved-1",
      );
  expect(savedEntry()?.listKey).toBe("workspace_session_draft:draft-1");

  // Releasing the startup attempt keeps the handoff listKey while the session stays active.
  act(() => {
    connection.startupAttempts.release(attemptId);
  });
  expect(connection.startupAttempts.getSnapshot()).toHaveLength(0);
  expect(savedEntry()?.listKey).toBe("workspace_session_draft:draft-1");

  // Archiving/removing the session prunes its stale handoff key when a new list replaces it.
  act(() => {
    connection.queryClient.setQueryData(workspaceSessionQueryKeys.list("alpha", false), []);
  });
  await waitFor(() => expect(result.current.entryCount).toBe(0));
  act(() => {
    connection.queryClient.setQueryData(workspaceSessionQueryKeys.list("alpha", false), [saved]);
  });
  await waitFor(() => expect(savedEntry()).toBeDefined());
  expect(savedEntry()?.listKey).toBeUndefined();
});

test("reads the task session lists when the task data arrives, before the model renders it", async () => {
  const readSessions = mock(
    async (_workspace: import("@openducktor/contracts").WorkspaceRef, taskIds: string[]) =>
      taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
  );
  const connection = createTestClientConnection({
    client: {
      sideChatsList: async () => [],
      sessionSnoozesList: async () => [],
      subagentsList: async () => [],
      // The test gives the task data itself, so this read never ends.
      tasksList: () => new Promise(() => {}),
      agentSessionsListForTasks: readSessions,
      workspaceSessionListActive: async () => [],
    },
  });
  const { queryClient } = connection;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );
  const workspaces = [alpha];
  renderHook(() => useSessionNavigationModel(workspaces, "none"), { wrapper });

  act(() => {
    queryClient.setQueryData(taskQueryKeys.repoData(alpha), {
      tasks: [
        createTaskCardFixture({ id: "build", status: "in_progress" }),
        createTaskCardFixture({ id: "done", status: "closed" }),
      ],
    });
    // React renders the new tasks only after this update.
    expect(queryClient.getQueryState(agentSessionQueryKeys.list(alpha, "build"))?.fetchStatus).toBe(
      "fetching",
    );
    expect(queryClient.getQueryState(agentSessionQueryKeys.list(alpha, "done"))).toBeUndefined();
  });

  await waitFor(() =>
    expect(queryClient.getQueryState(agentSessionQueryKeys.list(alpha, "build"))?.status).toBe(
      "success",
    ),
  );
  expect(readSessions.mock.calls.map(([, taskIds]) => taskIds)).toEqual([["build"]]);
});
