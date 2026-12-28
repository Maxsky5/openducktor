import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { createLiveSessionSnapshot } from "@openducktor/frontend-core/test-support/agent-session-live-fixture";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveSnapshot,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { QueryClient } from "@tanstack/react-query";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { createWorkspaceActivityObserver } from "@openducktor/frontend-core/workspace-activity/workspace-activity-observer";
import { sessionNavigationTargetKey } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { SessionReadStateProvider } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import type { HostClient } from "@openducktor/host-client";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { runtimeQueryKeys } from "@openducktor/frontend-core/queries/runtime";
import { runtimeCatalogQueryKeys } from "@openducktor/frontend-core/queries/runtime-catalog";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { SessionHistoryPreloadContext } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/session-history-preload-context";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
  createTaskCardFixture,
} from "@/test-utils/shared-test-fixtures";
import type { HostRuntimeStatusContextValue } from "@/types/state-slices";
import { SessionNavigationList } from "./session-navigation-list.test-view";
import { SessionSelectionProvider } from "./session-selection-scope";
import { SessionMenuProvider } from "./session-menu-provider";
import {
  betaWorkspace,
  navigationModel,
  NOW,
  taskSessionEntry,
  workspaceSessionEntry,
} from "./session-navigation.test-support";
import {
  testRunnersList,
  testTwoRunnerWorkspace,
  seedTestRunner,
  TEST_RUNNER_ID,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: betaWorkspace.workspaceId,
  workingDirectory: "/repos/beta/worktrees/task",
  runtimeKind: "codex" as const,
  externalSessionId: "root",
};
const session = (overrides: Partial<AgentSessionLiveSnapshot> = {}): AgentSessionLiveSnapshot =>
  createLiveSessionSnapshot(ref, {
    title: "Ship sign in",
    startedAt: new Date(NOW - 3600000).toISOString(),
    ...overrides,
  });
const question = {
  requestId: "question-1",
  requestInstanceId: "instance-1",
  blocking: false,
  questions: [{ header: "Scope", question: "Which account types should sign in?", options: [] }],
};
const approval = {
  requestId: "approval-1",
  requestType: "command_execution" as const,
  title: "Run verification",
  command: { command: "bun run test", workingDirectory: ref.workingDirectory },
  supportedReplyOutcomes: ["approve_once", "reject"] as const,
};
const fixtureEntry = () => {
  const task = createTaskCardFixture({
    id: "task-root",
    title: "Ship sign in",
    priority: 1,
    issueType: "feature",
    status: "in_progress",
    labels: ["auth"],
    description: "Sign in with a social account.",
    pullRequest: {
      providerId: "github",
      number: 134,
      url: "https://github.com/openai/openducktor/pull/134",
      state: "open",
      createdAt: "2026-03-12T12:24:09Z",
      updatedAt: "2026-03-12T12:24:09Z",
    },
  });
  const record = {
    ...ref,
    role: "build" as const,
    startedAt: new Date(NOW - 3600000).toISOString(),
    selectedModel: {
      runtimeKind: "codex" as const,
      providerId: "openai",
      modelId: "gpt-5.4",
      variant: "high",
    },
  };
  const entry = taskSessionEntry("root", {
    workspace: betaWorkspace,
    title: task.title,
    attention: ["question"],
    context: { kind: "task", task, sessions: [record] },
  });
  const target = {
    kind: "task_session" as const,
    workspaceId: betaWorkspace.workspaceId,
    taskId: task.id,
    role: "build" as const,
    identity: ref,
  };
  return {
    ...entry,
    target,
    key: sessionNavigationTargetKey(target),
  };
};

const observers: ReturnType<typeof createWorkspaceActivityObserver>[] = [];
// Host commands for the next mounted sidebar. Each test sets the commands it needs.
let hostClient: Partial<HostClient> = {};
afterEach(() => {
  observers.splice(0).forEach((observer) => observer.dispose());
  mock.restore();
  hostClient = {};
});

const mountSidebar = (
  sessions: AgentSessionLiveSnapshot[],
  entry: SessionNavigationEntry = fixtureEntry(),
  runtimeStatus: HostRuntimeStatusContextValue = createHostRuntimeStatusContextValue(),
  preload: ((identity: AgentSessionIdentity) => void) | null = null,
) => {
  let listener: ((envelope: AgentSessionLiveEnvelope) => void) | undefined;
  const observe = mock(
    (_input: RunnerWorkspaceRef, onEnvelope: (envelope: AgentSessionLiveEnvelope) => void) => {
      listener = onEnvelope;
      return () => {};
    },
  );
  const observer = createWorkspaceActivityObserver({
    observe,
    archivedSessions: {
      load: async () => {},
      read: () => ({ status: "ready", keys: new Set() }),
      subscribe: () => () => {},
    },
  });
  observers.push(observer);
  observer.syncWorkspaces([betaWorkspace], testRunnersList());
  const emit = (envelope: AgentSessionLiveEnvelope) => {
    if (!listener) throw new Error("Workspace observer is not attached.");
    listener(envelope);
  };
  emit({
    type: "snapshot",
    messageQueues: [],
    runnerId: ref.runnerId,
    workspaceId: ref.workspaceId,
    sessions,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  seedTestRunner(client);
  client.setQueryData(runtimeQueryKeys.definitions(), Object.values(RUNTIME_DESCRIPTORS_BY_KIND));
  const connection = createTestClientConnection({ client: hostClient, queryClient: client });
  const onOpen = mock(() => {});
  const other = workspaceSessionEntry("other");
  render(
    <MemoryRouter>
      <ClientConnectionProvider connection={connection}>
        <HostRuntimeStatusContext value={runtimeStatus}>
          <SessionMenuProvider>
            <WorkspaceActivityContext value={observer}>
              <VisibleSessionTargetProvider>
                <SessionReadStateProvider visibility={documentVisibility}>
                  <SessionSelectionProvider
                    selection={{ entryKey: other.key, visibleKey: other.key }}
                  >
                    <SessionHistoryPreloadContext value={preload}>
                      <SessionNavigationList
                        model={navigationModel({ needs_you: [entry], recent: [other] })}
                        onOpen={onOpen}
                        onRetry={() => {}}
                      />
                    </SessionHistoryPreloadContext>
                  </SessionSelectionProvider>
                </SessionReadStateProvider>
              </VisibleSessionTargetProvider>
            </WorkspaceActivityContext>
          </SessionMenuProvider>
        </HostRuntimeStatusContext>
      </ClientConnectionProvider>
    </MemoryRouter>,
  );
  return {
    client,
    observe,
    emit,
    onOpen,
    row: screen.getByRole("button", { name: new RegExp(entry.title) }),
  };
};
const openPreview = async (row: HTMLElement) => {
  fireEvent.focus(row);
  return screen.findByRole("dialog", { name: "Ship sign in" });
};

describe("Sidebar session previews", () => {
  test("the row and its open preview show the session runner when a second runner connects", async () => {
    const entry = fixtureEntry();
    const { client, row } = mountSidebar([session()], entry);
    const preview = await openPreview(row);
    expect(within(preview).queryByText("This computer")).toBeNull();
    expect(within(row).queryByText("This computer")).toBeNull();

    const { list } = testTwoRunnerWorkspace();
    const name = "Build workstation · Stockholm 01";
    list.runners[0]!.displayName = name;
    list.runners.reverse();
    act(() => {
      client.setQueryData(runnerQueryKeys.list, { ...list, revision: 1 });
    });
    await within(preview).findByText(name);
    expect(within(row).getByText(name)).toBeDefined();
    expect(within(row).getByText(entry.workspace.workspaceName)).toBeDefined();
  });

  test("moving across the row actions keeps the preview until Escape", async () => {
    const entry = workspaceSessionEntry("hover");
    const { row, onOpen } = mountSidebar([], entry);
    const actions = within(row.closest("li")!);
    expect(actions.queryByRole("button", { name: "Snooze session" })).toBeNull();
    jest.useFakeTimers();
    try {
      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      const snooze = actions.getByRole("button", { name: "Snooze session" });
      act(() => jest.advanceTimersByTime(180));
      const preview = screen.getByRole("dialog", { name: entry.title });
      fireEvent.pointerOut(row, { relatedTarget: snooze });
      act(() => jest.advanceTimersByTime(300));
      expect(preview.isConnected).toBe(true);
      const archive = actions.getByRole("button", { name: "Archive session" });
      fireEvent.pointerOut(snooze, { relatedTarget: archive });
      fireEvent.pointerMove(archive, { pointerType: "mouse" });
      act(() => jest.advanceTimersByTime(300));
      expect(screen.getByRole("tooltip").textContent).toBe("Archive session");
      expect(screen.getByRole("dialog", { name: entry.title }) === preview).toBe(true);
      fireEvent.keyDown(document, { key: "Escape" });
      act(() => jest.advanceTimersByTime(300));
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("tooltip")).toBeNull();
      expect(onOpen).not.toHaveBeenCalled();
      await act(async () => {});
    } finally {
      jest.useRealTimers();
    }
  });

  test.each(["open", "pending"] as const)(
    "Escape on the preview dismisses the %s action tooltip",
    async (state) => {
      const entry = workspaceSessionEntry("hover");
      const { row } = mountSidebar([], entry);
      jest.useFakeTimers();
      try {
        fireEvent.pointerEnter(row, { pointerType: "mouse" });
        const archive = within(row.closest("li")!).getByRole("button", { name: "Archive session" });
        act(() => jest.advanceTimersByTime(state === "open" ? 20 : 180));
        fireEvent.pointerOut(row, { relatedTarget: archive });
        fireEvent.pointerMove(archive, { pointerType: "mouse" });
        if (state === "open") {
          act(() => jest.advanceTimersByTime(100));
          expect(screen.getByRole("tooltip").textContent).toBe("Archive session");
          expect(row.getAttribute("aria-expanded")).toBe("false");
          act(() => jest.advanceTimersByTime(100));
        } else {
          expect(screen.queryByRole("tooltip")).toBeNull();
        }
        expect(row.getAttribute("aria-expanded")).toBe("true");
        fireEvent.keyDown(document, { key: "Escape" });
        act(() => jest.advanceTimersByTime(300));
        expect(row.getAttribute("aria-expanded")).toBe("false");
        expect(screen.queryByRole("tooltip")?.textContent).toBeUndefined();
        await act(async () => {});
      } finally {
        jest.useRealTimers();
      }
    },
  );

  test.each(["focused row", "pinned preview"] as const)(
    "Escape on the %s cancels the hovered row's pending preview and tooltip",
    async (source) => {
      const { row } = mountSidebar([], workspaceSessionEntry("hover"));
      const focused =
        source === "focused row" ? row : screen.getByRole("button", { name: /Chat other/ });
      jest.useFakeTimers();
      try {
        fireEvent.focus(focused);
        if (source === "pinned preview") fireEvent.keyDown(focused, { key: "ArrowRight" });
        else fireEvent.keyDown(focused, { key: "Escape" });
        act(() => jest.advanceTimersByTime(300));
        const target = source === "focused row" ? focused : screen.getByRole("dialog");
        fireEvent.pointerEnter(row, { pointerType: "mouse" });
        const archive = within(row.closest("li")!).getByRole("button", { name: "Archive session" });
        fireEvent.pointerMove(archive, { pointerType: "mouse" });
        act(() => jest.advanceTimersByTime(20));
        fireEvent.keyDown(target, { key: "Escape" });
        act(() => jest.advanceTimersByTime(300));
        expect(screen.queryByRole("dialog")?.textContent).toBeUndefined();
        expect(screen.queryByRole("tooltip")?.textContent).toBeUndefined();
        await act(async () => {});
      } finally {
        jest.useRealTimers();
      }
    },
  );

  test("a press on a row opens its session without its preview", () => {
    const { row } = mountSidebar([session()], fixtureEntry());
    fireEvent.pointerDown(row);
    fireEvent.focus(row);
    fireEvent.pointerUp(row);
    expect(screen.queryByRole("dialog", { name: "Ship sign in" })).toBeNull();
  });

  test("keyboard focus opens the preview after a press that ends outside the row", async () => {
    const { row } = mountSidebar([session()], fixtureEntry());
    jest.useFakeTimers();
    try {
      fireEvent.pointerDown(row);
      fireEvent.pointerLeave(row);
      fireEvent.pointerUp(document.body);
      // The close that the pointer scheduled runs before the keyboard comes back to the row.
      act(() => jest.advanceTimersByTime(300));
    } finally {
      jest.useRealTimers();
    }
    expect(await openPreview(row)).toBeTruthy();
  });

  test("loads the history of a session that the pointer or the focus rests on, not of one it crosses", async () => {
    jest.useFakeTimers();
    try {
      const preload = mock((_identity: AgentSessionIdentity) => {});
      const { row } = mountSidebar([session()], fixtureEntry(), undefined, preload);

      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      act(() => jest.advanceTimersByTime(40));
      fireEvent.pointerLeave(row, { pointerType: "mouse" });
      act(() => jest.advanceTimersByTime(200));
      expect(preload).not.toHaveBeenCalled();

      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      act(() => jest.advanceTimersByTime(80));
      expect(preload).toHaveBeenCalledTimes(1);
      expect(preload).toHaveBeenCalledWith(ref);

      // Keyboard focus waits the same time, so a pass with Tab starts no read.
      fireEvent.pointerLeave(row, { pointerType: "mouse" });
      fireEvent.focus(row);
      act(() => jest.advanceTimersByTime(40));
      expect(preload).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(40));
      expect(preload).toHaveBeenCalledTimes(2);

      // Focus that moves on before the delay ends starts no read.
      fireEvent.blur(row);
      fireEvent.focus(row);
      act(() => jest.advanceTimersByTime(40));
      fireEvent.blur(row, { relatedTarget: document.body });
      act(() => jest.advanceTimersByTime(80));
      expect(preload).toHaveBeenCalledTimes(2);
      // The preview that the focus opened places itself after this frame.
      await act(async () => {});
    } finally {
      jest.useRealTimers();
    }
  });

  test("resolves model aliases for the preview's own runtime and worktree, and reuses the catalog on reopen", async () => {
    const entry = fixtureEntry();
    if (entry.context.kind !== "task") throw new Error("Expected a task entry.");
    const claudeRef = { ...ref, runtimeKind: "claude" as const };
    const target = { ...entry.target, identity: claudeRef };
    const model = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "opus",
      variant: "high",
    };
    const catalog = createRuntimeCatalogFixture({
      models: {
        models: [
          {
            id: "opus",
            providerId: "claude",
            providerName: "Claude",
            modelId: "opus",
            modelName: "Opus 5.5",
            variants: ["high"],
            attachmentSupport: { image: true, audio: false, video: false, pdf: true },
          },
        ],
        defaultModelsByProvider: { claude: "opus" },
      },
    });
    const loadCatalog = mock(
      async (_input: Parameters<HostClient["agentRuntimeLoadCatalog"]>[0]) => catalog,
    );
    hostClient = { agentRuntimeLoadCatalog: loadCatalog };
    const { client, row, onOpen } = mountSidebar([], {
      ...entry,
      target,
      key: sessionNavigationTargetKey(target),
      runtimeKind: "claude",
      context: {
        ...entry.context,
        sessions: [{ ...entry.context.sessions[0]!, ...claudeRef, selectedModel: model }],
      },
    });
    client.setQueryData(
      runtimeCatalogQueryKeys.catalog({
        ...claudeRef,
        workingDirectory: "/repos/beta/another-worktree",
      }),
      createRuntimeCatalogFixture({ models: { models: [], defaultModelsByProvider: {} } }),
    );
    expect(loadCatalog).not.toHaveBeenCalled();
    const preview = await openPreview(row);
    const configuration = within(preview).getByLabelText("Session configuration");
    expect(await within(configuration).findByText("claude/Opus 5.5 · high")).toBeTruthy();
    expect(within(configuration).getByRole("img", { name: "Claude runtime" })).toBeTruthy();
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(loadCatalog.mock.calls[0]?.[0]).toEqual({
      runnerId: ref.runnerId,
      workspaceId: ref.workspaceId,
      runtimeKind: "claude",
      workingDirectory: ref.workingDirectory,
    });
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const reopened = await openPreview(row);
    expect(within(reopened).getByText("claude/Opus 5.5 · high")).toBeTruthy();
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("names the model from another folder of the profile without a catalog read", async () => {
    const loadCatalog = mock(async () =>
      createRuntimeCatalogFixture({ models: { models: [], defaultModelsByProvider: {} } }),
    );
    hostClient = { agentRuntimeLoadCatalog: loadCatalog };
    const { client, row } = mountSidebar([]);
    // Production keeps each catalog of an open workspace.
    client.setQueryDefaults(runtimeCatalogQueryKeys.allCatalogs, { gcTime: Infinity });
    client.setQueryData(
      runtimeCatalogQueryKeys.catalog({ ...ref, workingDirectory: "/repos/beta" }),
      createRuntimeCatalogFixture({
        models: {
          models: [
            {
              id: "openai/gpt-5.4",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-5.4",
              modelName: "GPT-5.4",
              variants: ["high"],
            },
          ],
          defaultModelsByProvider: {},
        },
      }),
    );

    const configuration = within(await openPreview(row)).getByLabelText("Session configuration");

    expect(within(configuration).getByText("openai/GPT-5.4 · high")).toBeTruthy();
    expect(loadCatalog).not.toHaveBeenCalled();
  });

  test("shows loading and does not read the catalog while the session runtime starts", async () => {
    const loadCatalog = mock(async () =>
      createRuntimeCatalogFixture({ models: { models: [], defaultModelsByProvider: {} } }),
    );
    hostClient = { agentRuntimeLoadCatalog: loadCatalog };
    const { row } = mountSidebar(
      [],
      fixtureEntry(),
      createHostRuntimeStatusContextValue({
        statusByKind: {
          [ref.runtimeKind]: createHostRuntimeStatusFixture({
            kind: ref.runtimeKind,
            state: "starting",
          }),
        },
      }),
    );

    const preview = await openPreview(row);
    const configuration = within(preview).getByLabelText("Session configuration");

    expect(within(configuration).getByText("Loading model details…")).toBeTruthy();
    expect(loadCatalog).not.toHaveBeenCalled();
  });

  test("says that a running session waits on background tasks", async () => {
    const entry = {
      ...fixtureEntry(),
      attention: [],
      status: { kind: "running" as const, waitingOnBackground: true as const },
    };
    const { row } = mountSidebar([], entry);

    const preview = await openPreview(row);
    const status = within(preview).getByText("Running and waiting on background tasks");
    expect(status.className).toContain("text-pending-muted");
    expect(status.querySelector(".lucide-hourglass")).not.toBeNull();
  });

  test("marks the workflow step of a session that waits on background tasks", async () => {
    const { row } = mountSidebar([
      session({
        activity: "running",
        foregroundTurnActive: false,
        backgroundTasks: [
          { taskId: "task-1", kind: "command", title: "bun run dev", stop: { allowed: true } },
        ],
      }),
    ]);

    const preview = await openPreview(row);
    const builder = within(within(preview).getByLabelText("Task workflow")).getByText("Builder");
    expect(
      within(builder.closest("li")!).getByRole("img", {
        name: "Running and waiting on background tasks",
      }),
    ).toBeTruthy();
  });

  test("shows task workflow, metadata, live model and effort without reading history or adding observers", async () => {
    const history = mock(async () => {
      throw new Error("A preview must not load history.");
    });
    hostClient = {
      agentRuntimeLoadSessionHistory: history,
      agentRuntimeLoadCatalog: async () =>
        createRuntimeCatalogFixture({
          models: {
            models: [
              {
                id: "gpt-5.5",
                providerId: "openai",
                providerName: "OpenAI",
                modelId: "gpt-5.5",
                modelName: "GPT-5.5",
                variants: ["xhigh", "medium"],
                attachmentSupport: { image: true, audio: false, video: false, pdf: true },
              },
            ],
            defaultModelsByProvider: { openai: "gpt-5.5" },
          },
        }),
    };
    const { row, observe, emit } = mountSidebar([
      session({ model: { providerId: "openai", modelId: "gpt-5.5", variant: "xhigh" } }),
    ]);
    const preview = await openPreview(row);
    expect(within(preview).getByLabelText("Task workflow").querySelectorAll("li")).toHaveLength(4);
    expect(within(preview).getByText("In progress")).toBeTruthy();
    expect(within(preview).getByText("P1")).toBeTruthy();
    expect(within(preview).getByText("Feature")).toBeTruthy();
    expect(within(preview).queryByLabelText("Task labels")).toBeNull();
    expect(within(preview).queryByText("auth")).toBeNull();
    expect(within(preview).queryByRole("button", { name: "Archive session" })).toBeNull();
    const header = preview.querySelector("header")!;
    expect(within(header).getByRole("button", { name: /PR #134/ })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Copy task ID" })).toBeTruthy();
    expect(within(preview).queryByText("Sign in with a social account.")).toBeNull();
    expect(within(preview).queryByText(/AI QA (required|optional)/)).toBeNull();
    expect(await within(preview).findByText("openai/GPT-5.5 · xhigh")).toBeTruthy();
    await act(async () =>
      emit({
        type: "session_upsert",
        session: session({
          model: { providerId: "openai", modelId: "gpt-5.5", variant: "medium" },
        }),
      }),
    );
    expect(within(preview).getByText("openai/GPT-5.5 · medium")).toBeTruthy();
    expect(observe).toHaveBeenCalledTimes(1);
    expect(history).not.toHaveBeenCalled();
  });

  test.each([
    ["local_repo_root", { id: "reviewer", name: "Code reviewer" }, "Custom role", "Built-in role"],
    [
      "local_repo_root",
      { id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, name: "Workflow designer" },
      "Built-in role",
      "Custom role",
    ],
    ["local_worktree", null, "Custom role", "Built-in role"],
  ] as const)(
    "shows the %s working directory and saved role %o in a workspace preview",
    async (kind, savedRole, roleLabel, otherRoleLabel) => {
      const entry = workspaceSessionEntry("workspace-chat", {
        workspace: betaWorkspace,
        title: "Ship sign in",
      });
      if (entry.context.kind !== "workspace") throw new Error("Expected a workspace session.");
      entry.context.session = {
        ...entry.context.session,
        externalSessionId: ref.externalSessionId,
        executionTarget:
          kind === "local_repo_root"
            ? { kind, workingDirectory: "/old/repo" }
            : {
                kind,
                workingDirectory: ref.workingDirectory,
                branchName: "chat",
                worktreeState: "present",
              },
        roleSnapshot: savedRole
          ? { ...savedRole, systemPrompt: "Private role instructions" }
          : null,
      };
      const { row } = mountSidebar([session()], entry);
      const preview = await openPreview(row);
      const role = within(preview).queryByLabelText(roleLabel);
      expect(role?.textContent ?? null).toBe(savedRole?.name ?? null);
      expect(within(preview).queryByLabelText(otherRoleLabel)).toBeNull();
      expect(within(preview).getByLabelText("Working directory").textContent).toBe(
        entry.context.session.executionTarget.workingDirectory,
      );
      expect(within(preview).queryByLabelText("Role lane")).toBeNull();
      expect(within(preview).queryByText("Private role instructions")).toBeNull();
      expect(within(preview).queryByText(/AI QA (required|optional)/)).toBeNull();
    },
  );

  test("shows the linked pull request of a workspace session", async () => {
    const entry = workspaceSessionEntry("workspace-chat", {
      workspace: betaWorkspace,
      title: "Ship sign in",
    });
    if (entry.context.kind !== "workspace") throw new Error("Expected a workspace session.");
    entry.context.session = {
      ...entry.context.session,
      pullRequest: {
        providerId: "github",
        number: 1458,
        url: "https://github.com/openai/openducktor/pull/1458",
        state: "open",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
      },
    };
    const { row } = mountSidebar([session()], entry);
    const preview = await openPreview(row);
    expect(within(preview).getByRole("button", { name: "PR #1458" })).toBeTruthy();
  });

  test("opens the latest full-identity role session or its task context when no session exists", async () => {
    const entry = fixtureEntry();
    if (entry.context.kind !== "task") throw new Error("Expected a task entry.");
    const olderQa = {
      ...entry.context.sessions[0]!,
      role: "qa" as const,
      externalSessionId: "shared-qa-id",
      startedAt: new Date(NOW - 7200000).toISOString(),
    };
    const latestQa = {
      ...olderQa,
      runtimeKind: "opencode" as const,
      workingDirectory: "/repos/beta/worktrees/qa",
      startedAt: new Date(NOW - 1800000).toISOString(),
    };
    const taskEntry = {
      ...entry,
      context: {
        ...entry.context,
        sessions: [...entry.context.sessions, olderQa, latestQa],
      },
    };
    const { row, onOpen } = mountSidebar([session()], taskEntry);
    const preview = await openPreview(row);
    expect(
      within(preview)
        .getByRole("button", { name: /^Builder/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(preview).getByRole("button", { name: /^QA/ }));
    expect(onOpen).toHaveBeenCalledWith(taskEntry, {
      kind: "task_session",
      workspaceId: betaWorkspace.workspaceId,
      taskId: entry.context.task.id,
      role: "qa",
      identity: {
        runnerId: latestQa.runnerId,
        externalSessionId: latestQa.externalSessionId,
        runtimeKind: latestQa.runtimeKind,
        workingDirectory: latestQa.workingDirectory,
      },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const reopened = await openPreview(row);
    fireEvent.click(within(reopened).getByRole("button", { name: /^Planner/ }));
    expect(onOpen).toHaveBeenLastCalledWith(taskEntry, {
      kind: "task",
      workspaceId: betaWorkspace.workspaceId,
      taskId: entry.context.task.id,
      role: "planner",
    });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  test("shows a catalog failure without blocking an inline question reply", async () => {
    const reply = mock(
      async (_input: Parameters<HostClient["agentSessionLiveReplyQuestion"]>[0]) => {},
    );
    hostClient = {
      agentSessionLiveReplyQuestion: reply,
      agentRuntimeLoadCatalog: async () => {
        throw new Error("Model catalog disconnected.");
      },
    };
    const { row, onOpen } = mountSidebar([session({ pendingQuestions: [question] })]);
    const preview = await openPreview(row);
    const configuration = within(preview).getByLabelText("Session configuration");
    expect((await within(configuration).findByRole("alert")).textContent).toBe(
      "Could not load model details: Model catalog disconnected.",
    );
    fireEvent.change(within(preview).getByRole("textbox"), {
      target: { value: "Personal accounts" },
    });
    fireEvent.click(within(preview).getByRole("button", { name: "Confirm Answers" }));
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    expect(reply.mock.calls[0]?.[0].answers).toEqual([["Personal accounts"]]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("answers a child question in another workspace, keeps failed answers, and does not navigate", async () => {
    const childRef = { ...ref, externalSessionId: "child" };
    const reply = mock(
      async (_input: Parameters<HostClient["agentSessionLiveReplyQuestion"]>[0]) => {},
    )
      .mockRejectedValueOnce(new Error("Runtime disconnected. Try again."))
      .mockResolvedValue(undefined);
    hostClient = { agentSessionLiveReplyQuestion: reply };
    const { row, onOpen, emit } = mountSidebar([
      session(),
      session({
        ref: childRef,
        parentExternalSessionId: "root",
        pendingQuestions: [question],
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      }),
    ]);
    const preview = await openPreview(row);
    expect(within(preview).getByText("Subagent request")).toBeTruthy();
    const answer = within(preview).getByRole("textbox", { name: "Free text answer" });
    if (!(answer instanceof HTMLTextAreaElement)) throw new Error("Expected a text answer field.");
    fireEvent.focus(answer);
    fireEvent.change(answer, { target: { value: "Personal and business accounts" } });
    jest.useFakeTimers();
    try {
      fireEvent.pointerLeave(preview, { pointerType: "mouse" });
      fireEvent.pointerEnter(screen.getByRole("button", { name: /Chat other/ }), {
        pointerType: "mouse",
      });
      act(() => jest.advanceTimersByTime(270));
    } finally {
      jest.useRealTimers();
    }
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Ship sign in" })).toBe(preview);
    fireEvent.click(within(preview).getByRole("button", { name: "Confirm Answers" }));
    await waitFor(() =>
      expect(within(preview).getByText("Runtime disconnected. Try again.")).toBeTruthy(),
    );
    expect(answer.value).toBe("Personal and business accounts");
    fireEvent.click(within(preview).getByRole("button", { name: "Confirm Answers" }));
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
    expect(reply.mock.calls[1]?.[0]).toEqual({
      ...childRef,
      requestId: question.requestId,
      requestInstanceId: question.requestInstanceId,
      answers: [["Personal and business accounts"]],
      blocking: false,
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    });
    expect(onOpen).not.toHaveBeenCalled();
    await act(async () =>
      emit({
        type: "session_upsert",
        session: session({ ref: childRef, parentExternalSessionId: "root" }),
      }),
    );
    expect(within(preview).queryByPlaceholderText("Write your answer...")).toBeNull();
  });

  test("limits permission choices to runtime capabilities and surfaces reply failures in place", async () => {
    const reply = mock(
      async (_input: Parameters<HostClient["agentSessionLiveReplyApproval"]>[0]) => {},
    )
      .mockRejectedValueOnce(new Error("Permission reply failed."))
      .mockResolvedValue(undefined);
    hostClient = { agentSessionLiveReplyApproval: reply };
    const { row, onOpen } = mountSidebar([
      session({
        pendingApprovals: [
          { ...approval, supportedReplyOutcomes: [...approval.supportedReplyOutcomes] },
        ],
      }),
    ]);
    const preview = await openPreview(row);
    expect(within(preview).getByText("Command: bun run test")).toBeTruthy();
    expect(within(preview).queryByRole("button", { name: "Always allow" })).toBeNull();
    fireEvent.click(within(preview).getByRole("button", { name: "Approve once" }));
    await waitFor(() => expect(within(preview).getByText("Permission reply failed.")).toBeTruthy());
    fireEvent.click(within(preview).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
    expect(reply.mock.calls[1]?.[0]).toEqual({
      ...ref,
      requestId: approval.requestId,
      outcome: "reject",
    });
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("lets keyboard users enter and dismiss the preview while keeping normal row navigation", async () => {
    const { row, onOpen } = mountSidebar([session({ pendingQuestions: [question] })]);
    const preview = await openPreview(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(document.activeElement).toBe(preview);
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(row);
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test("keeps identical child request IDs separate and excludes another working directory", async () => {
    const reply = mock(
      async (_input: Parameters<HostClient["agentSessionLiveReplyQuestion"]>[0]) => {},
    );
    hostClient = { agentSessionLiveReplyQuestion: reply };
    const child = (id: string, prompt: string) =>
      session({
        ref: { ...ref, externalSessionId: id },
        parentExternalSessionId: "root",
        pendingQuestions: [
          { ...question, questions: [{ header: id, question: prompt, options: [] }] },
        ],
      });
    const { row } = mountSidebar([
      session(),
      child("first-child", "First child question"),
      child("second-child", "Second child question"),
      session({
        ref: { ...ref, workingDirectory: "/repos/beta/other-worktree" },
        pendingQuestions: [
          {
            ...question,
            questions: [{ header: "Other", question: "Unrelated session question", options: [] }],
          },
        ],
      }),
    ]);
    const preview = await openPreview(row);
    expect(within(preview).queryByText("Unrelated session question")).toBeNull();
    const firstCard = within(preview).getByText("First child question").closest("section")!;
    const secondCard = within(preview).getByText("Second child question").closest("section")!;
    fireEvent.change(within(firstCard).getByRole("textbox"), { target: { value: "First answer" } });
    fireEvent.click(within(firstCard).getByRole("button", { name: "Confirm Answers" }));
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    expect(reply.mock.calls[0]?.[0].externalSessionId).toBe("first-child");
    expect(within(secondCard).getByRole("textbox").getAttribute("disabled")).toBeNull();
    expect(
      within(secondCard).getByRole("button", { name: "Confirm Answers" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  test("resets a replaced request's draft and removes terminal input before a new snapshot", async () => {
    const { row, emit } = mountSidebar([
      session({ pendingQuestions: [{ ...question, blocking: true }] }),
    ]);
    const preview = await openPreview(row);
    fireEvent.change(within(preview).getByRole("textbox"), { target: { value: "Old answer" } });
    await act(async () =>
      emit({
        type: "session_upsert",
        session: session({
          pendingQuestions: [{ ...question, requestInstanceId: "instance-2", blocking: true }],
        }),
      }),
    );
    const answer = within(preview).getByRole("textbox");
    if (!(answer instanceof HTMLTextAreaElement)) throw new Error("Expected a text answer field.");
    expect(answer.value).toBe("");
    expect(
      within(preview).getByRole("button", { name: "Confirm Answers" }).hasAttribute("disabled"),
    ).toBe(true);
    await act(async () =>
      emit({
        type: "transcript_event",
        event: {
          type: "session_finished",
          externalSessionId: ref.externalSessionId,
          sessionRef: ref,
          timestamp: new Date(NOW).toISOString(),
          message: "Completed",
        },
      }),
    );
    expect(within(preview).queryByRole("textbox")).toBeNull();
  });

  test("keeps requests visible but prevents replies after a failed live status read", async () => {
    const reply = mock(
      async (_input: Parameters<HostClient["agentSessionLiveReplyQuestion"]>[0]) => {},
    );
    hostClient = {
      agentSessionLiveReplyQuestion: reply,
      agentRuntimeLoadCatalog: async () =>
        createRuntimeCatalogFixture({ models: { models: [], defaultModelsByProvider: {} } }),
    };
    const { row, emit } = mountSidebar([session({ pendingQuestions: [question] })]);
    const preview = await openPreview(row);
    fireEvent.change(within(preview).getByRole("textbox"), {
      target: { value: "Keep this answer" },
    });
    await act(async () =>
      emit({
        type: "fault",
        ref,
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        message: "Status could not be read.",
        statusUnavailable: true,
      }),
    );
    expect(within(preview).getByRole("alert").textContent).toBe("Status could not be read.");
    const button = within(preview).getByRole("button", { name: "Confirm Answers" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(reply).not.toHaveBeenCalled();
    await act(async () =>
      emit({ type: "session_upsert", session: session({ pendingQuestions: [question] }) }),
    );
    expect(within(preview).queryByRole("alert")).toBeNull();
    expect(
      within(preview).getByRole("button", { name: "Confirm Answers" }).hasAttribute("disabled"),
    ).toBe(false);
  });
});
