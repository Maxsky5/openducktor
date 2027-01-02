import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import {
  REMOTE_SIDE_CHATS_CAPABILITY,
  type SideChat,
  type SidebarSessionGrouping,
  type WorkspaceSession,
} from "@openducktor/contracts";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import type { HostConnection } from "../../connection/host-connection";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { sideChatIdentity } from "../side-chat-model";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import {
  updateWorkspaceSessionQueries,
  workspaceSessionQueryKeys,
} from "../../queries/workspace-sessions";
import type { SessionNavigationWorkspace } from "./session-navigation-read-model";
import { WorkspaceActivityContext } from "../../workspace-activity/workspace-activity-context";
import {
  createWireTaskCardFixture,
  createWorkspaceActivityObserverStub,
} from "../../test-support/shared-test-fixtures";
import { sessionLiveFacts as facts } from "../../test-support/session-navigation-fixtures";
import { updateSessionSnooze } from "../../queries/session-snoozes";
import { useArchiveWorkspaceSession } from "../../workspace-sessions/use-archive-workspace-session";
import { useSessionNavigationModel } from "./use-session-navigation-model";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import { agentSessionRecordFixture } from "../../test-support/agent-session-record-fixture";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../../workspaces/workspace-functions";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";

const alpha: SessionNavigationWorkspace = {
  workspaceId: "alpha",
  workspaceName: "Alpha",
  checkouts: testWorkspaceRecordCheckouts("/alpha"),
  abbreviation: null,
  tileColor: null,
  iconDataUrl: null,
};
const beta: SessionNavigationWorkspace = {
  ...alpha,
  workspaceId: "beta",
  workspaceName: "Beta",
  checkouts: testWorkspaceRecordCheckouts("/beta"),
};

const record = (externalSessionId: string, workingDirectory: string, startedAt: string) =>
  agentSessionRecordFixture(externalSessionId, {
    runtimeKind: "codex",
    workingDirectory,
    startedAt,
  });

const chat = (id: string, workingDirectory: string, updatedAt: number) =>
  workspaceSessionRecord(id, {
    executionTarget: { kind: "local_repo_root", workingDirectory },
    createdAt: updatedAt,
    lastActivityAt: updatedAt,
    updatedAt,
  });

const emptySources = {
  sideChatsList: async () => [],
  sessionSnoozesList: async () => [],
  subagentsList: async () => [],
  tasksList: async () => [],
  agentSessionsListForTasks: async () => [],
  workspaceSessionListActive: async () => [],
};

const wrapperFor =
  (connection: ClientConnection, observer = createWorkspaceActivityObserverStub()) =>
  ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceActivityContext.Provider value={observer}>
        {children}
      </WorkspaceActivityContext.Provider>
    </ClientConnectionProvider>
  );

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
      ...emptySources,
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
  const wrapper = wrapperFor(connection, observer);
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
      ...emptySources,
      tasksList: async () => [createWireTaskCardFixture({ id: "task-1", title: "Retry me" })],
      agentSessionsListForTasks: async (_workspace, taskIds) => {
        batchReads += 1;
        if (batchReads === 1) throw new Error("Session records are locked.");
        return taskIds.map((taskId) => ({
          taskId,
          agentSessions: [record("native", "/alpha", "2026-09-30T06:00:00.000Z")],
        }));
      },
    },
  });
  const wrapper = wrapperFor(connection);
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
      ...emptySources,
      workspaceSessionListActive: async () => [chat("parent", "/alpha", 1)],
      sideChatsList,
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
  const wrapper = wrapperFor(connection, observer);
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
        ...emptySources,
        sideChatsList,
      },
    }),
  });
  const wrapper = wrapperFor(connection);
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
  const wrapper = wrapperFor(connection);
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
      ...emptySources,
      tasksList: async () => [
        createWireTaskCardFixture({ id: "cached", title: "Cached task" }),
        createWireTaskCardFixture({ id: "new", title: "New task" }),
      ],
      agentSessionsListForTasks: async () => {
        throw new Error("Session records are locked.");
      },
    },
  });
  const { queryClient } = connection;
  queryClient.setQueryData(agentSessionQueryKeys.list({ workspaceId: "alpha" }, "cached"), [
    record("native", "/alpha", "2026-09-30T06:00:00.000Z"),
  ]);
  const wrapper = wrapperFor(connection);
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
      ...emptySources,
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
  const wrapper = wrapperFor(connection);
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

  // A new chat moves every other record to another place in the list.
  act(() =>
    updateWorkspaceSessionQueries(
      connection.queryClient,
      "alpha",
      chat("new", "/alpha", Date.parse("2026-09-30T09:00:00.000Z")),
    ),
  );
  await waitFor(() => expect(result.current.entryCount).toBe(4));
  expect(result.current.groups[2]?.entries.slice(1)).toEqual(after.groups[2]?.entries ?? []);
  for (const [index, entry] of (after.groups[2]?.entries ?? []).entries())
    expect(result.current.groups[2]?.entries[index + 1]).toBe(entry);
});

test("gives a running chat a new entry when it starts to wait on background tasks", async () => {
  const chats = [chat("server", "/alpha", Date.parse("2026-09-30T07:00:00.000Z"))];
  const connection = createTestClientConnection({
    client: {
      ...emptySources,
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
        new Map([
          [
            TEST_RUNNER_ID,
            {
              kind: "ready" as const,
              sessions: new Map([[key, facts({ activityState: "running", waitingOnBackground })]]),
              faults: new Map(),
            },
          ],
        ]),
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
  const wrapper = wrapperFor(connection, observer);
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
      ...emptySources,
      workspaceSessionListActive: async () => chats,
    },
  });
  const wrapper = wrapperFor(connection);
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

test.each(["success", "failure"] as const)(
  "hides a chat from the start of its archive (%s)",
  async (outcome) => {
    const chats = [
      chat("archived", "/alpha", Date.parse("2026-09-30T07:00:00.000Z")),
      chat("kept", "/alpha", Date.parse("2026-09-30T06:00:00.000Z")),
    ];
    const reply = Promise.withResolvers<WorkspaceSession>();
    const dispatched = Promise.withResolvers<string>();
    let receive: Parameters<HostConnection["subscribeBackgroundOperationProgress"]>[0] | undefined;
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        client: {
          ...emptySources,
          workspaceSessionListActive: async () => chats,
          workspaceSessionArchive: (_input, tracking) => {
            if (!tracking) throw new Error("Archive did not request progress");
            dispatched.resolve(tracking.operationId);
            return reply.promise;
          },
        },
        subscribeBackgroundOperationProgress: async (listener) => {
          receive = listener;
          return () => {};
        },
      }),
    });
    const rendered: string[][] = [];
    const { result } = renderHook(
      () => {
        const { model } = useSessionNavigationModel([alpha], "none");
        const titles = model.groups.flatMap((group) => group.entries.map((entry) => entry.title));
        rendered.push(titles);
        return { titles, archive: useArchiveWorkspaceSession("alpha", "archived") };
      },
      { wrapper: wrapperFor(connection) },
    );
    await waitFor(() => expect(result.current.titles).toEqual(["Chat archived", "Chat kept"]));

    let archived: Promise<boolean> | undefined;
    act(() => {
      archived = result.current.archive.submit(
        {
          workspaceId: "alpha",
          runnerId: TEST_RUNNER_ID,
          sessionId: "archived",
          confirmStop: true,
          removeWorktree: false,
        },
        { workspaceLabel: "Alpha", targetLabel: "Chat archived" },
      );
    });
    expect(result.current.titles).toEqual(["Chat kept"]);
    const operationId = await dispatched.promise;
    rendered.length = 0;

    if (outcome === "success") {
      // The event can end the operation before the reply changes the list.
      act(() =>
        receive?.({
          channel: "openducktor://background-operation-progress",
          payload: {
            operationId,
            hostInstanceId: "host",
            workspace: { workspaceId: "alpha" },
            target: { kind: "chat", sessionId: "archived" },
            phase: "succeeded",
            revision: 1,
            steps: [],
          },
        }),
      );
      expect(result.current.archive.isPending).toBe(false);
      expect(result.current.titles).toEqual(["Chat kept"]);
      reply.resolve({ ...chats[0]!, archivedAt: 1 });
    } else reply.reject(new Error("The worktree is busy"));
    await act(async () => {
      expect(await archived).toBe(outcome === "success");
    });

    if (outcome === "failure") {
      await waitFor(() => expect(result.current.titles).toEqual(["Chat archived", "Chat kept"]));
      return;
    }
    await waitFor(() =>
      expect(
        connection.queryClient.getQueryData(workspaceSessionQueryKeys.list("alpha", false)),
      ).toEqual([chats[1]]),
    );
    // A row that comes back for one render would play its motion again.
    expect(rendered.every((titles) => titles.join() === "Chat kept")).toBe(true);

    act(() => updateWorkspaceSessionQueries(connection.queryClient, "alpha", chats[0]!));
    await waitFor(() => expect(result.current.titles).toEqual(["Chat archived", "Chat kept"]));
  },
);

test("keeps the draft key when moving workspaces and ignores hidden untouched draft removal", async () => {
  const connection = createTestClientConnection({
    client: {
      ...emptySources,
    },
  });
  const wrapper = wrapperFor(connection);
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
      ...emptySources,
      workspaceSessionListActive: async () => [saved],
    },
  });
  const wrapper = wrapperFor(connection);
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

test("No project before its first use shows its drafts and reads no saved list", async () => {
  // The host fails each list read without a handler.
  const connection = createTestClientConnection();
  const store = connection.drafts.newWorkspaceSessions;
  const draft = store.createDraft(UNUSED_NO_PROJECT_WORKSPACE.workspaceId);
  const workspaces = [UNUSED_NO_PROJECT_WORKSPACE];
  const { result } = renderHook(
    () =>
      useSessionNavigationModel(workspaces, "none", { includeUntouchedDraftId: draft.id }).model,
    { wrapper: wrapperFor(connection) },
  );
  await act(async () => {});
  expect(result.current).toMatchObject({
    isLoading: false,
    liveLoadingWorkspaceIds: [],
    issues: [],
    entryCount: 1,
  });
});
