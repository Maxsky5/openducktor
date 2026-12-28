import { expect, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
  seedTestRunner,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  type GitBranch,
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
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { createRuntimeDefinitionsContextValue } from "@/pages/agents/agent-studio-test-utils";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRepoSettingsConfigFixture,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { WorkspaceSessionDraftView } from "./workspace-session-draft-view";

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
    models: [
      {
        id: "openai/gpt-5",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5",
        modelName: "GPT-5",
        variants: ["high"],
      },
    ],
    defaultModelsByProvider: { openai: "gpt-5" },
    profiles: [],
  },
});

function setup(
  overrides: Partial<HostClient> = {},
  options: { workspaces?: (typeof WORKSPACE)[]; runtimeVersion?: string } = {},
) {
  const workspaces = options.workspaces ?? [WORKSPACE];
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
    workspaceGetRepoConfig: async () => ({
      ...createRepoSettingsConfigFixture(WORKSPACE.workspaceId, REPO_PATH),
      blockedSharedSettings: null,
      workspaceName: WORKSPACE.workspaceName,
      defaultModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      defaultTargetBranch: { remote: "origin", branch: "main" },
      branchPrefix: "odt",
      agentStudioState: { openTaskIds: [] },
    }),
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
  const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE.workspaceId);
  const saved: Array<{ record: WorkspaceSession; attemptId: string }> = [];
  let discarded = 0;

  function LiveDraftHost() {
    const current = useNewWorkspaceSessionDraft(draft.id);
    const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
    if (!current) return null;
    return (
      <>
        <div ref={setHeaderSlot} />
        <WorkspaceSessionDraftView
          headerSlot={headerSlot}
          viewControls={null}
          supportsTools
          workspace={WORKSPACE}
          draft={current}
          onDiscard={() => {
            discarded += 1;
          }}
          onSwitchWorkspace={(workspaceId) => {
            switchedTo.push(workspaceId);
          }}
          onSwitchRunner={(apply) => apply()}
          onSavedRecord={(record, attemptId) => {
            saved.push({ record, attemptId });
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
            value={{ activeWorkspace: WORKSPACE, setActiveWorkspace: () => {} }}
          >
            <WorkspaceStateContext
              value={createWorkspaceStateFixture({
                activeWorkspace: WORKSPACE,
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
                <HostRuntimeStatusContext value={runtimeStatus}>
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
                </HostRuntimeStatusContext>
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

const SAVED_RECORD: WorkspaceSession = {
  runnerId: TEST_RUNNER_ID,
  id: "saved-session-1",
  runtimeKind: "codex",
  externalSessionId: "native-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: REPO_PATH },
  roleSnapshot: null,
  selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
  generatedTitle: "Inspect draft launch",
  manualTitle: null,
  targetBranch: { remote: "origin", branch: "main" },
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: null,
};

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
    expect(h.saved[0]?.record.id).toBe(SAVED_RECORD.id);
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
    const editButton = await view.findByRole("button", { name: "Edit choices" }, { timeout: 400 });
    const retryButton = await view.findByRole("button", { name: "Retry" }, { timeout: 400 });
    expect(editButton).toBeDefined();
    expect(retryButton).toBeDefined();
    fireEvent.click(retryButton);
    await waitFor(() => expect(retried).toBe(1), { timeout: 400 });
  } finally {
    view.unmount();
    await h.connection.dispose();
  }
});
