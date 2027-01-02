import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { expect, mock, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
  testRunnersList,
  testTwoRunnerWorkspace,
  seedTestRunner,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  type GitBranch,
  type HostRuntimeStatus,
  GOAL_SLASH_COMMAND,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
  type WorkspaceSession,
  type WorkspaceSessionLaunchRequest,
  type WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import {
  ActiveWorkspaceContext,
  RuntimeDefinitionsContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { HostRuntimeStatusProvider } from "@openducktor/frontend-core/app-state/providers/host-runtime-status-provider";
import { toInlineCommentDraftOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { useNewWorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createStartupLiveSourceFake } from "@openducktor/frontend-core/test-support/startup-live-source-fake";
import type { HostClient } from "@openducktor/host-client";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { type ComponentType, type PropsWithChildren, useState } from "react";
import { MemoryRouter } from "react-router";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { createRuntimeDefinitionsContextValue } from "@/pages/agents/agent-studio-test-utils";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRepoSettingsConfigFixture,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { WorkspaceSessionDraftView } from "./workspace-session-draft-view";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";

const REPO_PATH = "/repo";

const WORKSPACE = createWorkspaceRecordFixture({
  workspaceId: "ws-1",
  workspaceName: "Demo Repo",
  checkouts: testWorkspaceRecordCheckouts(REPO_PATH),
});

const SECOND_WORKSPACE = createWorkspaceRecordFixture({
  workspaceId: "ws-2",
  workspaceName: "Other Repo",
  checkouts: testWorkspaceRecordCheckouts("/other-repo"),
});

const BRANCHES: GitBranch[] = [
  { name: "main", isCurrent: true, isRemote: false },
  { name: "origin/main", isCurrent: false, isRemote: true },
];

const MODEL_CATALOG = createRuntimeCatalogFixture({
  models: {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", { variants: ["high"] })],
    defaultModelsByProvider: { openai: "gpt-5" },
    profiles: [],
  },
});

const repoConfig = (
  workspaceId: string,
): Awaited<ReturnType<HostClient["workspaceGetRepoConfig"]>> => ({
  ...createRepoSettingsConfigFixture(workspaceId, REPO_PATH),
  blockedSharedSettings: null,
  workspaceName: WORKSPACE.workspaceName,
  defaultModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
  defaultTargetBranch: { remote: "origin", branch: "main" },
  branchPrefix: "odt",
  agentStudioState: { openTaskIds: [] },
});

function setup(
  overrides: Partial<HostClient> = {},
  options: {
    workspaces?: (typeof WORKSPACE)[];
    runtimeVersion?: string;
    /** The live runtime status of each runner. Every runner is ready without it. */
    runtimeStatus?: ComponentType<PropsWithChildren>;
  } = {},
) {
  const workspaces = options.workspaces ?? [WORKSPACE];
  const workspace = workspaces[0]!;
  const switchedTo: string[] = [];
  const runtimeStatus = createHostRuntimeStatusContextValue({
    statusByKind: {
      codex: createHostRuntimeStatusFixture({
        kind: "codex",
        version: options.runtimeVersion ?? null,
      }),
    },
  });
  const hostClient: Partial<HostClient> = {
    workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    workspaceGetRepoConfig: async (workspaceId) => repoConfig(workspaceId),
    customAgentRoleList: async () => [
      {
        id: "role-1",
        name: "Architect",
        systemPrompt: "Focus on architecture.",
      },
    ],
    gitGetBranches: async () => BRANCHES,
    workspaceSessionWorktreesList: async () => ({ worktrees: [] }),
    agentRuntimeLoadCatalog: async () => MODEL_CATALOG,
    ...overrides,
  };
  const connection = createTestClientConnection({ client: hostClient });
  seedTestRunner(connection.queryClient);
  const sessions = createAgentSessionsStore();
  const draft = connection.drafts.newWorkspaceSessions.createDraft(workspace.workspaceId);
  const saved: WorkspaceSession[] = [];
  let discarded = 0;
  let setCheckouts: (checkouts: (typeof workspace)["checkouts"]) => void = () => {};
  const ReadyRuntimeStatus = ({ children }: PropsWithChildren) => (
    <HostRuntimeStatusContext value={runtimeStatus}>{children}</HostRuntimeStatusContext>
  );
  const RuntimeStatus = options.runtimeStatus ?? ReadyRuntimeStatus;

  function LiveDraftHost() {
    const current = useNewWorkspaceSessionDraft(draft.id);
    const [checkouts, updateCheckouts] = useState(workspace.checkouts);
    setCheckouts = updateCheckouts;
    const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
    if (!current) return null;
    return (
      <>
        <div ref={setHeaderSlot} />
        <WorkspaceSessionDraftView
          headerSlot={headerSlot}
          viewControls={null}
          supportsTools
          workspace={{ ...workspace, checkouts }}
          draft={current}
          onDiscard={() => {
            discarded += 1;
          }}
          onSwitchWorkspace={(workspaceId) => {
            switchedTo.push(workspaceId);
          }}
          onSwitchRunner={(apply) => apply()}
          onSavedRecord={(record) => {
            saved.push(record);
          }}
        />
      </>
    );
  }

  const renderView = () =>
    render(
      <MemoryRouter>
        <QueryProvider connection={connection}>
          <ActiveWorkspaceContext
            value={{ activeWorkspace: workspace, setActiveWorkspace: () => {} }}
          >
            <WorkspaceStateContext
              value={createWorkspaceStateFixture({
                activeWorkspace: workspace,
                workspaces,
              })}
            >
              <RuntimeDefinitionsContext
                value={createRuntimeDefinitionsContextValue({
                  runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                  availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                  loadRepoRuntimeCatalog: async () => MODEL_CATALOG,
                })}
              >
                <RuntimeStatus>
                  <AgentSessionsContext value={sessions}>
                    <AgentOperationsContext
                      // SAFETY: test double only exercises sendAgentMessage via draft launch recovery.
                      value={{ sendAgentMessage: async () => {} } as never}
                    >
                      <SettingsModalProvider>
                        <WorkspacePreviewTransitionGuardProvider>
                          <LiveDraftHost />
                        </WorkspacePreviewTransitionGuardProvider>
                      </SettingsModalProvider>
                    </AgentOperationsContext>
                  </AgentSessionsContext>
                </RuntimeStatus>
              </RuntimeDefinitionsContext>
            </WorkspaceStateContext>
          </ActiveWorkspaceContext>
        </QueryProvider>
      </MemoryRouter>,
    );

  return {
    connection,
    sessions,
    draft,
    saved,
    switchedTo,
    getDiscarded: () => discarded,
    setCheckouts: (checkouts: (typeof workspace)["checkouts"]) => setCheckouts(checkouts),
    renderView,
  };
}

test("omits manual Name input, keeps composer clean across location changes, and puts Manage roles inside role picker", async () => {
  const h = setup();
  const view = h.renderView();
  try {
    expect(view.queryByLabelText(/^Name$/i)).toBeNull();
    expect(view.getByRole("heading", { name: "Start a new session" })).toBeDefined();
    expect(view.getByRole("button", { name: "Workspace: Demo Repo" })).toBeDefined();
    expect(view.queryByRole("button", { name: "Manage roles" })).toBeNull();

    fireEvent.click(view.getByRole("button", { name: /Discard/i }));
    expect(h.getDiscarded()).toBe(1);

    fireEvent.click(await view.findByRole("button", { name: "Work location" }));
    fireEvent.click(await view.findByText("New worktree"));
    expect(h.connection.drafts.newWorkspaceSessions.getDraft(h.draft.id)?.options.location).toBe(
      "local_worktree",
    );
    expect(view.getByRole("button", { name: "Worktree options: Auto branch" })).toBeDefined();
    await waitFor(() => {
      expect(view.queryByText("Create an isolated branch worktree")).toBeNull();
    });
    fireEvent.click(view.getByRole("button", { name: "Worktree options: Auto branch" }));
    expect(await view.findByLabelText("Branch name")).toBeDefined();
    fireEvent.click(view.getByRole("button", { name: "Custom folder name" }));
    fireEvent.change(await view.findByLabelText("Folder name"), {
      target: { value: "fix-login" },
    });
    expect(view.getByRole("button", { name: "Worktree options: odt/fix-login" })).toBeDefined();
    fireEvent.click(view.getByRole("button", { name: "Reset" }));
    expect(view.getByRole("button", { name: "Worktree options: Auto branch" })).toBeDefined();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    fireEvent.click(await view.findByRole("button", { name: "Work location" }));
    fireEvent.click(await view.findByText("Existing worktree"));
    expect(view.queryByText("Select an existing worktree.")).toBeNull();

    const roleButton = await view.findByRole("button", { name: "Role" });
    await waitFor(() => {
      expect(roleButton.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(roleButton);
    expect(await view.findByRole("button", { name: "Manage roles…" })).toBeDefined();
    const builtinRole = view.getByRole("option", { name: /Workflow designer/ });
    expect(builtinRole.textContent).toContain("Built-in");
    expect(view.getByRole("option", { name: /Architect/ }).textContent).not.toContain("Built-in");
    fireEvent.click(builtinRole);
    expect(
      h.connection.drafts.newWorkspaceSessions.getDraft(h.draft.id)?.options.customAgentRoleId,
    ).toBe("builtin:workflow-designer");
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("shows the offline runner until the only local checkout recovers", async () => {
  const h = setup();
  const list = testRunnersList();
  list.runners[0] = { ...list.runners[0]!, status: "offline", instanceId: null };
  h.connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const view = h.renderView();
  try {
    const bar = within(view.getByRole("region", { name: "Session options" }));
    expect(bar.getByText(/Runner offline.*This computer/)).toBeDefined();
    expect(bar.getByRole("button", { name: "Work location" })).toHaveProperty("disabled", true);

    await act(async () => {
      h.connection.queryClient.setQueryData(runnerQueryKeys.list, {
        ...testRunnersList(),
        revision: list.revision + 1,
      });
    });
    await waitFor(() =>
      expect(bar.getByRole("button", { name: "Work location" })).toHaveProperty("disabled", false),
    );
    expect(bar.queryByText(/This computer/)).toBeNull();
    expect(bar.queryByRole("button", { name: "Runner" })).toBeNull();
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

const offlineStudio = () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  return {
    remote,
    onlineList: { ...list, revision: 1 },
    onlineCheckouts: checkouts,
    offlineList: {
      ...list,
      revision: 2,
      runners: list.runners.map((row) =>
        row.runnerId === remote.runnerId
          ? { ...row, status: "offline" as const, instanceId: null }
          : row,
      ),
    },
    // The server does not know the folder of an offline runner.
    offlineCheckouts: checkouts.map((row) =>
      row.runnerId === remote.runnerId ? { ...row, checkout: null } : row,
    ),
  };
};

const draftControls = (view: ReturnType<typeof render>) => {
  const bar = within(view.getByRole("region", { name: "Session options" }));
  return [view.getByRole("button", { name: /^Select model/ }), ...bar.getAllByRole("button")];
};
// The status of the runner is hidden text. Its icon shows it.
const controlText = (control: HTMLElement) => control.textContent?.replace(/O(n|ff)line$/, "");
const enabledControls = (view: ReturnType<typeof render>) =>
  draftControls(view)
    .filter((control) => !control.matches(":disabled, [aria-disabled=true]"))
    .map(controlText);

test("a runner that goes offline keeps each control of the draft with its last value", async () => {
  const studio = offlineStudio();
  const { remote } = studio;
  const branches = mock(async () => BRANCHES);
  let instanceId = "first";
  let state: HostRuntimeStatus["state"] = "ready";
  const h = setup(
    {
      gitGetBranches: branches,
      runtimeStatus: async () => ({
        hostInstanceId: instanceId,
        runtimes: [createHostRuntimeStatusFixture({ kind: "codex", state, runtimeId: instanceId })],
        mcpBridge: createHostMcpBridgeStatusFixture(),
      }),
    },
    {
      workspaces: [{ ...WORKSPACE, checkouts: studio.onlineCheckouts }],
      runtimeStatus: HostRuntimeStatusProvider,
    },
  );
  h.connection.queryClient.setQueryData(runnerQueryKeys.list, studio.onlineList);
  h.connection.drafts.newWorkspaceSessions.updateOptions(h.draft.id, {
    runnerId: remote.runnerId,
  });
  h.connection.drafts.newWorkspaceSessions.updateComposer(h.draft.id, {
    segments: [{ kind: "text", id: "text-1", text: "Inspect the draft" }],
    attachments: [],
  });
  const view = h.renderView();
  const returnAs = (nextInstanceId: string, nextState: typeof state, revision: number) =>
    act(async () => {
      instanceId = nextInstanceId;
      state = nextState;
      h.connection.queryClient.setQueryData(runnerQueryKeys.list, {
        ...studio.onlineList,
        revision,
        runners: studio.onlineList.runners.map((row) =>
          row.runnerId === remote.runnerId ? { ...row, instanceId } : row,
        ),
      });
      h.setCheckouts(studio.onlineCheckouts);
    });
  try {
    const send = view.getByRole("button", { name: "Send message" });
    const online = ["GPT-5High", "Studio", "Current checkout", "origin/main", "No role", "MCP"];
    await waitFor(() => expect(draftControls(view).map(controlText)).toEqual(online));
    await waitFor(() => expect(enabledControls(view)).toEqual(online));
    await waitFor(() => expect(send).toHaveProperty("disabled", false));
    const reads = branches.mock.calls.length;

    await act(async () => {
      h.connection.queryClient.setQueryData(runnerQueryKeys.list, studio.offlineList);
      h.setCheckouts(studio.offlineCheckouts);
    });
    const bar = within(view.getByRole("region", { name: "Session options" }));
    await bar.findByText(/Runner offline/);
    expect(draftControls(view).map(controlText)).toEqual(online);
    expect(enabledControls(view)).toEqual(["Studio"]);
    expect(send).toHaveProperty("disabled", true);
    expect(branches).toHaveBeenCalledTimes(reads);

    // The last models show while the new runtime starts, but it cannot run a session yet.
    await returnAs("second", "starting", 3);
    await waitFor(() => expect(enabledControls(view)).toEqual(online));
    expect(send).toHaveProperty("disabled", true);
    await returnAs("third", "ready", 4);
    await waitFor(() => expect(send).toHaveProperty("disabled", false));
    expect(draftControls(view).map(controlText)).toEqual(online);
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("a draft for a runner that was never online shows the defaults of the workspace", async () => {
  const studio = offlineStudio();
  const branches = mock(async () => BRANCHES);
  const h = setup(
    {
      gitGetBranches: branches,
      workspaceGetRepoConfig: async (workspaceId, runnerId) => {
        if (runnerId) throw new Error("Runner offline");
        return repoConfig(workspaceId);
      },
    },
    {
      workspaces: [{ ...WORKSPACE, checkouts: studio.offlineCheckouts }],
      runtimeStatus: HostRuntimeStatusProvider,
    },
  );
  h.connection.queryClient.setQueryData(runnerQueryKeys.list, studio.offlineList);
  h.connection.drafts.newWorkspaceSessions.updateOptions(h.draft.id, {
    runnerId: studio.remote.runnerId,
  });
  const view = h.renderView();
  try {
    await waitFor(() =>
      expect(draftControls(view).map(controlText)).toEqual([
        "gpt-5",
        "Studio",
        "Current checkout",
        "origin/main",
        "No role",
        "MCP",
      ]),
    );
    expect(enabledControls(view)).toEqual(["Studio"]);
    expect(branches).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("a new draft opens on the embedded checkout and can switch to a remote checkout", async () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const h = setup({}, { workspaces: [{ ...WORKSPACE, checkouts }] });
  h.connection.queryClient.setQueryData(runnerQueryKeys.list, {
    ...list,
    revision: list.revision + 1,
  });
  const view = h.renderView();
  try {
    const bar = within(view.getByRole("region", { name: "Session options" }));
    const location = bar.getByRole("button", { name: "Work location" });
    const runner = bar.getByRole("button", { name: "Runner" });
    expect(runner.textContent).toContain("This computer");
    expect(location).toHaveProperty("disabled", false);
    fireEvent.click(runner);
    fireEvent.click(await view.findByRole("option", { name: /Studio.*Online/ }));
    expect(h.connection.drafts.newWorkspaceSessions.getDraft(h.draft.id)?.options.runnerId).toBe(
      remote.runnerId,
    );
    await waitFor(() => expect(location).toHaveProperty("disabled", false));
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("switches workspace from the inline workspace picker when multiple workspaces are open", async () => {
  const h = setup({}, { workspaces: [WORKSPACE, SECOND_WORKSPACE] });
  const view = h.renderView();
  try {
    fireEvent.click(view.getByRole("button", { name: "Workspace: Demo Repo" }));
    fireEvent.click(await view.findByText("Other Repo"));
    expect(h.switchedTo).toEqual([SECOND_WORKSPACE.workspaceId]);
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

const SAVED_RECORD: WorkspaceSession = workspaceSessionRecord("saved-session-1", {
  externalSessionId: "native-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: REPO_PATH },
  selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
  generatedTitle: "Inspect draft launch",
  targetBranch: { remote: "origin", branch: "main" },
});

/** Types the first message of the draft and clicks Send. */
async function sendFirstMessage(view: ReturnType<typeof render>, text: string): Promise<void> {
  const editor = view.container.querySelector("[data-composer-editor]");
  if (!(editor instanceof HTMLElement)) throw new Error("Expected composer editor");
  await waitFor(
    () => {
      expect(editor.getAttribute("contenteditable")).toBe("true");
    },
    { timeout: 400 },
  );
  await act(async () => {
    editor.textContent = text;
    fireEvent.input(editor);
  });
  const sendButton = await view.findByRole("button", { name: "Send message" }, { timeout: 400 });
  await waitFor(
    () => {
      expect(sendButton.hasAttribute("disabled")).toBe(false);
    },
    { timeout: 400 },
  );
  await act(async () => {
    fireEvent.click(sendButton);
  });
}

test("submits deferred workspace_session_launch and hands off on host save", async () => {
  const requests: WorkspaceSessionLaunchRequest[] = [];
  let live!: ReturnType<typeof createStartupLiveSourceFake>;
  const h = setup({
    workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
      requests.push(request);
      const runtimeSession = {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "native-1",
        runtimeKind: "codex" as const,
        workingDirectory: REPO_PATH,
        startedAt: "2026-10-27T00:00:00.000Z",
        status: "idle" as const,
      };
      return {
        workspaceId: WORKSPACE.workspaceId,
        status: "completed",
        sessionId: SAVED_RECORD.id,
        record: SAVED_RECORD,
        session: runtimeSession,
        startupProgress: request.startup
          ? {
              ...live.prepared({
                context: request.startup,
                workspaceId: WORKSPACE.workspaceId,
                scope: { kind: "workspace", sessionId: SAVED_RECORD.id, draftId: request.draftId },
                ownership: {
                  state: "saved",
                  target: { kind: "workspace", record: SAVED_RECORD, runtimeSession },
                },
              }),
              steps: [
                {
                  id: "checkout",
                  label: "Use current checkout",
                  state: "completed",
                  details: [REPO_PATH],
                },
                { id: "prepare", label: "Start session", state: "completed", details: [] },
                {
                  id: "instruction",
                  label: "Send first message",
                  state: "completed",
                  details: [],
                },
              ],
            }
          : undefined,
      };
    },
  });
  live = createStartupLiveSourceFake(h.connection.queryClient);
  const view = h.renderView();
  try {
    await sendFirstMessage(view, "Inspect draft launch");
    await waitFor(() => expect(requests).toHaveLength(1), { timeout: 400 });
    expect(requests[0]?.draftId).toBe(h.draft.id);
    expect(requests[0]?.location).toBe("local_repo_root");
    await waitFor(() => expect(h.saved).toHaveLength(1), { timeout: 400 });
    expect(h.saved[0]?.id).toBe(SAVED_RECORD.id);
    expect(h.connection.drafts.newWorkspaceSessions.getDraft(h.draft.id)).toBeNull();
  } finally {
    view.unmount();
    live.dispose();
    await h.connection.dispose();
  }
});

test("a launch that saves the session but does not send a typed /goal keeps the typed text", async () => {
  const h = setup(
    {
      workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => ({
        workspaceId: WORKSPACE.workspaceId,
        status: "failed",
        sessionId: SAVED_RECORD.id,
        record: SAVED_RECORD,
        unsentInstruction: request.parts,
      }),
    },
    { runtimeVersion: "0.166.0" },
  );
  const live = createStartupLiveSourceFake(h.connection.queryClient);
  const view = h.renderView();
  try {
    await sendFirstMessage(view, "/goal Ship the feature");
    const identity = { workspaceId: WORKSPACE.workspaceId, workspaceSessionId: SAVED_RECORD.id };
    await waitFor(
      () =>
        expect(h.connection.drafts.chat.hydrate(identity, null).segments).toMatchObject([
          { kind: "text", text: "/goal Ship the feature" },
        ]),
      { timeout: 400 },
    );
  } finally {
    view.unmount();
    live.dispose();
    await h.connection.dispose();
  }
});

test.each([
  {
    entry: "typed",
    segments: [{ kind: "text" as const, id: "text-1", text: "/goal finish tests" }],
  },
  {
    entry: "picked in the menu",
    segments: [
      { kind: "slash_command" as const, id: "command-1", command: GOAL_SLASH_COMMAND },
      { kind: "text" as const, id: "text-1", text: " finish tests" },
    ],
  },
])(
  "a /goal that is $entry sends only the objective and keeps the comments",
  async ({ segments }) => {
    const requests: WorkspaceSessionLaunchRequest[] = [];
    const h = setup(
      {
        workspaceSessionLaunch: async (request) => {
          requests.push(request);
          throw new Error("The launch stops here.");
        },
      },
      { runtimeVersion: "0.166.0" },
    );
    const live = createStartupLiveSourceFake(h.connection.queryClient);
    const commentOwner = toInlineCommentDraftOwnerKey({
      kind: "workspace_session",
      workspaceId: WORKSPACE.workspaceId,
      sessionId: h.draft.id,
    });
    if (commentOwner === null) throw new Error("Expected a comment owner.");
    const comments = h.connection.drafts.inlineComments.getState;
    comments().addDraft(commentOwner, {
      filePath: "README.md",
      diffScope: "uncommitted",
      startLine: 1,
      endLine: 1,
      side: "new",
      text: "Review this",
      codeContext: [{ lineNumber: 1, text: "# Demo", isSelected: true }],
    });
    h.connection.drafts.newWorkspaceSessions.updateComposer(h.draft.id, {
      segments: [...segments],
      attachments: [],
    });
    const view = h.renderView();
    try {
      const sendButton = await view.findByRole(
        "button",
        { name: "Send message" },
        { timeout: 400 },
      );
      await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false), {
        timeout: 400,
      });
      await act(async () => {
        fireEvent.click(sendButton);
      });
      await waitFor(() => expect(requests).toHaveLength(1), { timeout: 400 });
      expect(requests[0]?.parts).toMatchObject([
        { kind: "slash_command", command: { id: GOAL_SLASH_COMMAND.id } },
        { kind: "text" },
      ]);
      expect(JSON.stringify(requests[0]?.parts)).not.toContain("Git Diff Comments");
      expect(comments().getPendingDrafts(commentOwner)).toMatchObject([
        { text: "Review this", status: "pending" },
      ]);
    } finally {
      view.unmount();
      live.dispose();
      await h.connection.dispose();
    }
  },
);

test("blocks sending session-requiring system slash commands in a new session draft", async () => {
  const h = setup();
  h.connection.drafts.newWorkspaceSessions.updateComposer(h.draft.id, {
    segments: [
      { kind: "slash_command", id: "cmd-1", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND },
    ],
    attachments: [],
  });
  const view = h.renderView();
  try {
    const sendButton = await view.findByRole("button", { name: "Send message" }, { timeout: 400 });
    expect(sendButton.hasAttribute("disabled")).toBe(true);
    expect(
      await view.findByText(/\/compact requires an existing session/i, {}, { timeout: 400 }),
    ).toBeDefined();
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("reopening a failed draft whose attempt is in notification restores inline trace and recovery actions", async () => {
  const h = setup();
  let retried = 0;
  const attemptId = h.connection.startupAttempts.begin({
    origin: {
      workspaceId: WORKSPACE.workspaceId,
      runnerId: TEST_RUNNER_ID,
      scope: { kind: "workspace", draftId: h.draft.id },
    },
    label: "Background draft",
    presentation: "notification",
    instructionRequired: true,
    submittedComposer: {
      segments: [{ id: "t1", kind: "text", text: "Background draft" }],
      attachments: [],
    },
  });
  h.connection.startupAttempts.fail(attemptId, "Worktree creation failed.", true);
  h.connection.startupAttempts.setRecoveryActions(attemptId, [
    {
      kind: "edit_choices",
      label: "Edit choices",
      run: () => {
        h.connection.startupAttempts.release(attemptId);
      },
    },
    {
      kind: "retry",
      label: "Retry",
      run: () => {
        retried += 1;
      },
    },
  ]);

  const view = h.renderView();
  try {
    await waitFor(
      () => {
        expect(h.connection.startupAttempts.getAttempt(attemptId)?.presentation).toBe("inline");
      },
      { timeout: 400 },
    );
    await view.findByRole("button", { name: "Edit choices" }, { timeout: 400 });
    const retryButton = await view.findByRole("button", { name: "Retry" }, { timeout: 400 });
    fireEvent.click(retryButton);
    await waitFor(() => expect(retried).toBe(1), { timeout: 400 });
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});

test("a No project draft has no location, worktree, or branch, and starts in a session folder", async () => {
  const launches: WorkspaceSessionLaunchRequest[] = [];
  const h = setup(
    {
      workspaceSessionLaunch: async (request) => {
        launches.push(request);
        throw new Error("The runner refused the start.");
      },
    },
    { workspaces: [UNUSED_NO_PROJECT_WORKSPACE, WORKSPACE] },
  );
  const live = createStartupLiveSourceFake(h.connection.queryClient);
  const view = h.renderView();
  try {
    await waitFor(() =>
      expect(draftControls(view).map(controlText)).toEqual(["GPT-5High", "No role", "MCP"]),
    );
    await sendFirstMessage(view, "What is a monad?");
    await waitFor(() => expect(launches).toHaveLength(1));
    expect(launches[0]).toMatchObject({ location: "session_folder" });
  } finally {
    view.unmount();
    live.dispose();
    await h.connection.dispose();
  }
});

test("the workspace choice of a new session offers No project before its first use", async () => {
  const h = setup();
  const view = h.renderView();
  try {
    fireEvent.click(view.getByRole("button", { name: "Workspace: Demo Repo" }));
    fireEvent.click(await view.findByRole("option", { name: "No project" }));
    expect(h.switchedTo).toEqual([UNUSED_NO_PROJECT_WORKSPACE.workspaceId]);
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});
