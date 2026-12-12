import { testWorkspaceRecordCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { AgentChatSurfaceModel } from "@/components/features/agents/agent-chat/agent-chat.types";
import { AgentChatSendProviders } from "@openducktor/frontend-core/test-support/agent-chat-send-providers";
import { MemoryRouter } from "react-router";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import { createAgentChatSendFixture } from "@openducktor/frontend-core/test-support/agent-chat-send-fixture";
import { describe, expect, mock, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { act, createElement, createRef, type ReactElement } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatComposer } from "@/components/features/agents/agent-chat/agent-chat-composer";
import { AgentChatSettingsProvider } from "@/components/features/agents/agent-chat/agent-chat-settings-context";
import { createComposerDraft } from "@/components/features/agents/agent-chat/agent-chat-test-fixtures";
import { AgentChatThread } from "@/components/features/agents/agent-chat/agent-chat-thread";
import { getAgentSessionActivityStateFromSession } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  createAgentSessionsStore,
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { sessionMessageAt } from "@openducktor/frontend-core/test-support/session-message-test-helpers";
import {
  type AgentSessionFixtureOverrides,
  createChatSettingsFixture,
} from "@/test-utils/shared-test-fixtures";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { readyAgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";
import {
  type AgentStudioChatDraftScope,
  agentStudioChatDraftScopeKey,
} from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  createAgentSessionFixture,
  createSelectedSessionTranscriptStateFixture,
  createHookHarness as createSharedHookHarness,
  createTaskCardFixture,
} from "./agent-studio-test-utils";
import { TEST_ROLE_OPTIONS as ROLE_OPTIONS } from "@/components/features/agents/agent-chat/agent-chat-test-fixtures";
import { buildRoleLabelByRole } from "./agents-page-view-model";
import {
  type AgentStudioSelectedSessionContextInput,
  buildAgentStudioSelectedSessionContext,
} from "./selected-session/selected-session-context";

const renderToStaticMarkup = (element: ReactElement): string =>
  renderMarkup(createElement(QueryProvider, null, element));

// A load in a test hook counts against the 1000 ms limit of the hook.
const { useAgentStudioPageModels } = await import("./use-agent-studio-page-models");
type UseAgentStudioPageModelsHook = typeof useAgentStudioPageModels;

type HookArgs = Parameters<UseAgentStudioPageModelsHook>[0] & { sessions: AgentSessionSummary[] };
const DEFAULT_SKILLS: HookArgs["modelSelection"]["skills"] = [];
const reloadSessionReadModel = () => undefined;

const draftScopeFixture = (taskId: string): AgentStudioChatDraftScope => ({
  taskId,
  role: "planner",
  session: null,
});

type SelectedSessionTestCore = Omit<
  AgentStudioSelectedSessionContextInput,
  "documents" | "selectedSession" | "sessionActions" | "roleLabelByRole"
> & {
  selectedSessionIdentity: AgentStudioSelectedSessionContextInput["selectedSession"]["identity"];
  selectedSessionActivityState: AgentStudioSelectedSessionContextInput["selectedSession"]["activityState"];
  selectedSessionModel: AgentStudioSelectedSessionContextInput["selectedSession"]["selectedModel"];
  loadedSession: AgentStudioSelectedSessionContextInput["selectedSession"]["loadedSession"];
  sessionRuntimeData: AgentStudioSelectedSessionContextInput["selectedSession"]["runtimeData"];
  transcriptState: AgentStudioSelectedSessionContextInput["selectedSession"]["transcriptState"];
};

type HookArgsOverrides = {
  artifactScope?: HookArgs["artifactScope"];
  sessions?: AgentSessionSummary[];
  selectedSessionCore?: Partial<SelectedSessionTestCore>;
  runtimeReadiness?: Partial<
    AgentStudioSelectedSessionContextInput["selectedSession"]["runtimeReadiness"]
  >;
  sessionActions?: Partial<HookArgs["sessionActions"]>;
  selectedSessionActions?: Partial<AgentStudioSelectedSessionContextInput["sessionActions"]>;
  modelSelection?: Partial<HookArgs["modelSelection"]>;
  selectedSessionContextUsage?: HookArgs["modelSelection"]["selectedSessionContextUsage"];
  chatSettings?: Partial<NonNullable<HookArgs["chatSettings"]>> | null;
  composer?: Partial<HookArgs["composer"]>;
};

const createTask = () =>
  createTaskCardFixture({
    artifactSummary: {
      spec: { present: true },
      plan: { present: false },
      qaReport: { present: false },
    },
  });

type CreateSessionOverrides = AgentSessionFixtureOverrides;

const createSession = (
  externalSessionId = "external-1",
  overrides: CreateSessionOverrides = {},
): AgentSessionState => {
  return createAgentSessionFixture({
    externalSessionId,
    status: "running",
    ...overrides,
  });
};

const summarizeSessions = (sessions: AgentSessionState[]) => sessions.map(toAgentSessionSummary);

const emptyRuntimeData = {
  modelCatalog: null,
  todos: [],
  isLoadingModelCatalog: false,
  catalogError: null,
  todosError: null,
  runtimePolicyError: null,
  contextError: null,
};

const createPendingApproval = (
  requestId = "perm-1",
  actionName = "shell",
  affectedPaths = ["bun test"],
) => ({
  requestId,
  requestType: "permission_grant" as const,
  title: `Approve permission: ${actionName}`,
  summary: `Approval request for ${actionName}.`,
  affectedPaths,
  action: { name: actionName },
  mutation: "mutating" as const,
  supportedReplyOutcomes: ["approve_once" as const, "approve_session" as const, "reject" as const],
});

const createPendingQuestion = (requestId = "question-1") => ({
  requestId,
  questions: [
    {
      header: "Question",
      question: "Need input",
      options: [{ label: "Reply", description: "Provide input" }],
    },
  ],
});

const createHookArgs = (overrides: HookArgsOverrides = {}): HookArgs => {
  const defaultSession = createSession();
  const sessionsForTask = overrides.selectedSessionCore?.sessionsForTask ?? [
    toAgentSessionSummary(defaultSession),
  ];
  const loadedSession =
    overrides.selectedSessionCore?.loadedSession !== undefined
      ? overrides.selectedSessionCore.loadedSession
      : defaultSession;
  const selectedSessionIdentity =
    overrides.selectedSessionCore?.selectedSessionIdentity !== undefined
      ? overrides.selectedSessionCore.selectedSessionIdentity
      : loadedSession
        ? toAgentSessionIdentity(loadedSession)
        : null;
  const selectedSessionActivityState =
    overrides.selectedSessionCore?.selectedSessionActivityState !== undefined
      ? overrides.selectedSessionCore.selectedSessionActivityState
      : loadedSession
        ? getAgentSessionActivityStateFromSession(loadedSession)
        : null;
  const selectedSessionModel =
    overrides.selectedSessionCore?.selectedSessionModel !== undefined
      ? overrides.selectedSessionCore.selectedSessionModel
      : (loadedSession?.selectedModel ?? null);

  const selectedSessionCore: SelectedSessionTestCore = {
    taskId: "task-1",
    role: "spec",
    selectedTask: createTask(),
    transcriptState: createSelectedSessionTranscriptStateFixture(),
    sessionRuntimeData: emptyRuntimeData,
    ...overrides.selectedSessionCore,
    sessionsForTask,
    selectedSessionIdentity,
    selectedSessionActivityState,
    selectedSessionModel,
    loadedSession,
  };

  const runtimeReadiness: AgentStudioSelectedSessionContextInput["selectedSession"]["runtimeReadiness"] =
    {
      state: "ready",
      message: null,
      isLoadingChecks: false,
      refreshChecks: async () => {},
      ...overrides.runtimeReadiness,
    };
  const sessionActions: HookArgs["sessionActions"] = {
    handleWorkflowStepSelect: () => {},
    handleSessionSelectionChange: () => {},
    handlePrepareMessageFirstSession: () => {},
    handleQuickAction: () => {},
    openTaskDetails: () => {},
    runTaskQuickAction: () => {},
    isStarting: false,
    isSessionWorking: true,
    isWaitingInput: false,
    messageDelivery: createAgentChatSendFixture(),
    sessionMentionScope: null,
    canUseKickoffPrompt: false,
    kickoffLabel: "Start Spec",
    canStopSession: true,
    canResumeSession: false,
    isResumingSession: false,
    resumeSessionError: null,
    persistentResumeError: null,
    onResumeSession: () => {},
    onCancelAutoResume: async () => {},
    startLaunchKickoff: async () => {},
    sendAgentMessage: async () => null,
    stopAgentSession: async () => {},
    loadAgentSessionHistory: async () => null,
    ...overrides.sessionActions,
  };
  const selectedSessionActions: AgentStudioSelectedSessionContextInput["sessionActions"] = {
    onSubmitQuestionAnswers: async () => {},
    isSubmittingQuestionByRequestId: {},
    isSubmittingApprovalByRequestId: {},
    approvalReplyErrorByRequestId: {},
    onReplyApproval: async () => {},
    ...overrides.selectedSessionActions,
  };
  const modelSelection: HookArgs["modelSelection"] = {
    selectedModelSelection: null,
    speed: null,
    isSelectionCatalogLoading: false,
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: false,
    supportsSubagentReferences: false,
    slashCommandCatalog: { commands: [] },
    slashCommands: [],
    slashCommandsError: null,
    isSlashCommandsLoading: false,
    skillCatalog: null,
    skills: DEFAULT_SKILLS,
    skillsError: null,
    isSkillsLoading: false,
    subagentCatalog: null,
    subagents: [],
    subagentsError: null,
    isSubagentsLoading: false,
    retrySlashCommands: null,
    retrySkills: null,
    retrySubagents: null,
    onCatalogMenuOpen: () => {},
    searchFiles: async () => [],
    agentOptions: [{ value: "spec", label: "Spec" }],
    modelPicker: {
      runtimes: [],
      value: null,
      selectionPolicy: { kind: "editable" as const },
      favoriteState: {
        favorites: [],
        isLoading: false,
        readError: null,
        isMutationPending: false,
        mutationError: null,
        canMutate: true,
        toggleFavorite: () => {},
        retryRead: () => {},
        retryMutation: () => {},
      },
      onValueChange: () => {},
      onOpenChange: () => {},
    },
    variantOptions: [],
    onSelectAgent: () => {},
    onSelectVariant: () => {},
    selectedSessionContextUsage: overrides.selectedSessionContextUsage ?? {
      totalTokens: 12,
      contextWindow: 100,
    },
    ...overrides.modelSelection,
  };
  const chatSettings =
    overrides.chatSettings === null ? null : createChatSettingsFixture(overrides.chatSettings);
  const composer = {
    workspaceId: "workspace-repo",
    draftScope: {
      taskId: selectedSessionCore.taskId,
      role: selectedSessionCore.role,
      session: selectedSessionCore.selectedSessionIdentity,
    },
    ...overrides.composer!,
  };
  const selectedSession = {
    ...buildAgentStudioSelectedSessionContext({
      taskId: selectedSessionCore.taskId,
      role: selectedSessionCore.role,
      selectedTask: selectedSessionCore.selectedTask,
      sessionsForTask: selectedSessionCore.sessionsForTask,
      selectedSession: {
        preparation: { ready: true, error: null },
        identity: selectedSessionCore.selectedSessionIdentity,
        activityState: selectedSessionCore.selectedSessionActivityState,
        selectedModel: selectedSessionCore.selectedSessionModel,
        loadedSession: selectedSessionCore.loadedSession,
        runtimeData: selectedSessionCore.sessionRuntimeData,
        runtimeReadiness,
        transcriptState: selectedSessionCore.transcriptState,
        sessionAuxiliaryError: null,
      },
      sessionActions: selectedSessionActions,
      roleLabelByRole: buildRoleLabelByRole(ROLE_OPTIONS),
    }),
  };

  return {
    artifactScope: overrides.artifactScope ?? null,
    sessions: overrides.sessions ?? sessionsForTask,
    selectedSession,
    sessionActions,
    modelSelection,
    chatSettings,
    runtimeDefinitions: [
      structuredClone(OPENCODE_RUNTIME_DESCRIPTOR),
      structuredClone(CODEX_RUNTIME_DESCRIPTOR),
    ],
    composer,
  };
};

const createHookHarness = (initialProps: HookArgs) => {
  const store = createAgentSessionsStore("/repo");
  const setSessions = (props: HookArgs) => {
    store.setSessionCollection(
      () =>
        new Map(
          props.sessions.map((summary) => {
            const session = createSession(summary.externalSessionId, {
              sessionAssociation: {
                kind: "workflow",
                workspaceId: summary.workspaceId,
                taskId: summary.taskId,
                role: summary.role,
              },
              runtimeKind: summary.runtimeKind,
              workingDirectory: summary.workingDirectory,
              pendingApprovals: Array.from({ length: summary.pendingApprovalCount }, (_, index) =>
                createPendingApproval(`approval-${index}`),
              ),
              pendingQuestions: Array.from({ length: summary.pendingQuestionCount }, (_, index) =>
                createPendingQuestion(`question-${index}`),
              ),
            });
            return [agentSessionIdentityKey(session), session];
          }),
        ),
    );
  };
  setSessions(initialProps);
  const harness = createSharedHookHarness(useAgentStudioPageModels, initialProps, {
    wrapper: ({ children }) =>
      createElement(
        AgentSessionReadModelStateContext.Provider,
        {
          value: {
            sessionReadModelLoadState: readyAgentSessionReadModelLoadState("/repo"),
            reloadSessionReadModel,
            getSessionFault: () => null,
            workspaceSessionRecordsError: null,
          },
        },
        createElement(
          ActiveWorkspaceContext.Provider,
          {
            value: {
              activeWorkspace: {
                workspaceId: "workspace-1",
                workspaceName: "Workspace",
                checkout: testWorkspaceRecordCheckout(),
              },
              setActiveWorkspace: () => {},
            },
          },
          createElement(
            AgentSessionsContext.Provider,
            { value: store },
            createElement(
              MemoryRouter,
              null,
              createElement(AgentChatSendProviders, null, children),
            ),
          ),
        ),
      ),
  });
  return {
    ...harness,
    update: async (props: HookArgs) => {
      await act(async () => {
        setSessions(props);
      });
      await harness.update(props);
    },
  };
};

const createAgentChatThreadElement = (model: AgentChatSurfaceModel) =>
  createElement(
    QueryProvider,
    null,
    createElement(
      AgentChatSettingsProvider,
      { value: model.chatSettings },
      createElement(AgentChatThread, { model: model.thread }),
    ),
  );

describe("useAgentStudioPageModels", () => {
  test("keeps the task composer editable while preparation blocks Send", async () => {
    const args = createHookArgs({
      sessionActions: { messageDelivery: createAgentChatSendFixture({ canSend: false }) },
    });
    args.selectedSession.selectedSession.preparation = { ready: false, error: null };
    const harness = createHookHarness(args);
    try {
      await harness.mount();
      const composer = harness.getLatest().agentChatModel.composer!;
      expect(composer.canSend).toBe(false);
      expect(composer.isReadOnly).toBe(false);
      expect(composer.readOnlyReason).toBeNull();
      args.selectedSession.selectedSession.preparation = { ready: true, error: null };
      args.sessionActions.messageDelivery = createAgentChatSendFixture({ canSend: true });
      await harness.update(args);
      const prepared = harness.getLatest().agentChatModel.composer!;
      expect(prepared.canSend).toBe(true);
      expect(prepared.isReadOnly).toBe(false);
      expect(prepared.selectedModelSelection).toEqual(composer.selectedModelSelection);
      expect(prepared.contextUsage).toEqual(composer.contextUsage);
      expect(prepared.speed).toEqual(composer.speed);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps Claude skill presentation and pending Recheck feedback in task chat", async () => {
    const skill = { id: "review", name: "review", path: "review", title: "Review code" };
    const session = createSession("claude-parent", {
      runtimeKind: "claude",
      selectedModel: null,
      messages: [
        {
          id: "plain-skill",
          role: "user",
          content: "/review",
          timestamp: "2026-10-08T10:00:00.000Z",
          meta: { kind: "user", state: "read" },
        },
      ],
    });
    const props = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      modelSelection: { skills: [skill] },
    });
    const harness = createHookHarness(props);
    await harness.mount();
    try {
      const model = harness.getLatest().agentChatModel.thread;
      const html = renderToStaticMarkup(
        createAgentChatThreadElement(harness.getLatest().agentChatModel),
      );
      expect(html).toContain('title="Review code"');
      expect(model.sessionAccentColor).toBe("var(--odt-runtime-accent-claude)");
      const refreshChecks = mock(async () => {});
      await harness.update({
        ...props,
        selectedSession: {
          ...props.selectedSession,
          selectedSession: {
            ...props.selectedSession.selectedSession,
            transcriptState: { kind: "runtime_waiting" },
            runtimeReadiness: {
              state: "blocked",
              message: "Runtime unavailable",
              isLoadingChecks: true,
              refreshChecks,
            },
          },
        },
      });
      const action = harness.getLatest().agentChatModel.thread.transcript.notice?.action;
      expect(action).toMatchObject({ label: "Recheck", disabled: true, isPending: true });
      action?.onAction();
      expect(refreshChecks).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("indexes mirrored child input without double counting or losing explicit response identity", async () => {
    const child = createSession("shared-child", {
      workingDirectory: "/child",
      pendingApprovals: [createPendingApproval("approval-child")],
    });
    const source = {
      kind: "subagent" as const,
      parentExternalSessionId: "parent",
      childExternalSessionId: "shared-child",
      subagentCorrelationKey: "child-part",
    };
    const parent = createSession("parent", {
      pendingApprovals: [
        {
          ...createPendingApproval("approval-child"),
          source,
          responseSession: {
            ...toAgentSessionIdentity(child),
            sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
          },
        },
      ],
      pendingQuestions: [{ ...createPendingQuestion("question-child"), source }],
    });
    const harness = createHookHarness(
      createHookArgs({
        sessions: summarizeSessions([child]),
        selectedSessionCore: {
          loadedSession: parent,
        },
      }),
    );
    await harness.mount();
    try {
      const thread = harness.getLatest().agentChatModel.thread;
      expect(thread.subagentPendingApprovalCountBySessionKey).toEqual({
        [agentSessionIdentityKey(child)]: 1,
      });
      expect(thread.subagentPendingQuestionCountBySessionKey).toEqual({
        [agentSessionIdentityKey({
          ...toAgentSessionIdentity(parent),
          externalSessionId: "shared-child",
        })]: 1,
      });
    } finally {
      await harness.unmount();
    }
  });
  test.each(["spec", "planner", "build", "qa"] as const)(
    "shows custom slash commands in the %s task composer",
    async (role) => {
      const command = { id: "review", trigger: "review", title: "Review", hints: [] };
      const selected = createSession("external-command", {
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role,
        },
      });
      const harness = createHookHarness(
        createHookArgs({
          selectedSessionCore: { role, loadedSession: selected },
          modelSelection: {
            slashCommands: [command],
            slashCommandCatalog: { commands: [command] },
          },
        }),
      );
      try {
        await harness.mount();
        const composer = harness.getLatest().agentChatModel.composer!;
        expect(composer.slashCommands).toEqual([command]);
        expect(composer.slashCommandsError).toBeNull();
        expect(composer.isReadOnly).toBe(false);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("offers OpenCode subagents before a workflow session exists", async () => {
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          selectedSessionIdentity: null,
          loadedSession: null,
          sessionsForTask: [],
        },
        modelSelection: {
          selectedModelSelection: { runtimeKind: "opencode", providerId: "test", modelId: "model" },
          supportsSubagentReferences: true,
          subagents: [{ id: "research", name: "research" }],
        },
      }),
    );
    try {
      await harness.mount();
      const composer = harness.getLatest().agentChatModel.composer!;
      expect(composer.supportsSubagentReferences).toBe(true);
      expect(composer.subagents).toEqual([{ id: "research", name: "research" }]);
      expect(composer.subagentsError).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a read-only composer model available before a task is selected", async () => {
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          taskId: "",
          selectedTask: null,
          sessionsForTask: [],
          loadedSession: null,
        },
      }),
    );

    await harness.mount();

    const state = harness.getLatest();
    expect(state.agentChatModel.composer!.isReadOnly).toBe(true);
    expect(state.agentChatModel.composer!.readOnlyReason).toBe("Select a task to begin.");
    expect(state.agentChatModel.thread.emptyState?.title).toBe("Select a task to begin.");

    await harness.unmount();
  });

  test("builds page models and forwards wrapper callbacks", async () => {
    const onRefreshChecks = mock(async () => {});
    const onKickoff = mock(async () => {});
    const onSend = mock(async () => true);
    const onStopSession = mock(async () => {});

    const harness = createHookHarness(
      createHookArgs({
        selectedSessionContextUsage: { totalTokens: 12, contextWindow: 100 },
        composer: {
          draftScope: draftScopeFixture("draft-message"),
        },
        runtimeReadiness: {
          refreshChecks: onRefreshChecks,
        },
        sessionActions: {
          messageDelivery: createAgentChatSendFixture({ onSend }),
          stopAgentSession: onStopSession,
          startLaunchKickoff: onKickoff,
        },
      }),
    );

    await harness.mount();

    const state = harness.getLatest();
    expect(state.agentStudioHeaderModel.taskId).toBe("task-1");
    expect(state.agentChatModel.composer!.contextUsage).toEqual({
      totalTokens: 12,
      contextWindow: 100,
    });
    expect(state.agentChatModel.composer!.draftScope.persistence).not.toBeNull();
    expect(state.agentChatModel.thread.isInteractionEnabled).toBe(true);
    expect(state.agentChatModel.thread.isSessionWorking).toBe(true);
    expect(state.agentChatModel.chatSettings?.showThinkingMessages).toBe(false);

    await state.agentChatModel.composer!.onSend(createComposerDraft("message"), "default");
    state.agentChatModel.composer!.onStopSession();

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onStopSession).toHaveBeenCalledTimes(1);

    await harness.unmount();
  });

  test("does not project stale loaded messages from another runtime identity", async () => {
    const selectedSession = createSession("session-shared", {
      runtimeKind: "codex",
      workingDirectory: "/repo/selected-worktree",
      status: "running",
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5-codex",
        profileId: "selected-builder",
      },
    });
    const staleLoadedSession = createSession("session-shared", {
      runtimeKind: "opencode",
      workingDirectory: "/repo/stale-worktree",
      status: "stopped",
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        profileId: "stale-builder",
      },
      messages: [
        {
          id: "message-1",
          role: "assistant",
          content: "Loaded messages still belong to the live transcript.",
          timestamp: "2026-02-22T10:00:00.000Z",
        },
      ],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          selectedSessionIdentity: toAgentSessionIdentity(selectedSession),
          selectedSessionActivityState: "running",
          selectedSessionModel: selectedSession.selectedModel,
          loadedSession: staleLoadedSession,
          sessionsForTask: summarizeSessions([selectedSession]),
        },
        modelSelection: {},
      }),
    );

    await harness.mount();

    const chatModel = harness.getLatest().agentChatModel;
    expect(chatModel.thread.transcript.session).toBeNull();
    expect(chatModel.thread.isSessionWorking).toBe(false);
    expect(chatModel.thread.sessionAccentColor).toBe("var(--odt-runtime-accent-codex)");
    expect(chatModel.composer!.accentColor).toBe("var(--odt-runtime-accent-codex)");

    await harness.unmount();
  });

  test("preserves active Codex runtime identity for composer accent while catalog loads", async () => {
    const codexSession = createSession("session-codex", {
      runtimeKind: "codex",
      selectedModel: null,
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: codexSession,
          sessionRuntimeData: {
            modelCatalog: null,
            todos: [],
            isLoadingModelCatalog: true,
            catalogError: null,
            todosError: null,
            runtimePolicyError: null,
            contextError: null,
          },
          sessionsForTask: [toAgentSessionSummary(codexSession)],
        },
        modelSelection: {
          selectedModelSelection: {
            runtimeKind: "opencode",
            providerId: "openai",
            modelId: "gpt-5.3-codex",
            profileId: "Ares (Legacy Agent)",
          },
          supportsProfiles: false,
        },
      }),
    );

    await harness.mount();

    const composer = harness.getLatest().agentChatModel.composer!;
    expect(composer.accentColor).toBe("var(--odt-runtime-accent-codex)");

    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(
          AgentChatSettingsProvider,
          { value: harness.getLatest().agentChatModel.chatSettings },
          // The accent check renders no session mentions, which need a router.
          createElement(AgentChatComposer, {
            model: { ...composer!, isSessionWorking: true, sessionMentionScope: null },
          }),
        ),
      ),
    );
    expect(html).toContain("--odt-border-ray-color:var(--odt-runtime-accent-codex)");

    await harness.unmount();
  });

  test("forwards session runtime data errors into the chat thread model", async () => {
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          sessionRuntimeData: {
            modelCatalog: null,
            todos: [],
            isLoadingModelCatalog: false,
            catalogError: null,
            todosError: "todos unavailable",
            runtimePolicyError: null,
            contextError: null,
          },
        },
      }),
    );

    await harness.mount();

    expect(harness.getLatest().agentChatModel.thread.sessionAuxiliaryError).toContain(
      "todos unavailable",
    );

    await harness.unmount();
  });

  test("keeps an unconfirmed continuation failure in the chat error when Resume is unavailable", async () => {
    const harness = createHookHarness(
      createHookArgs({
        sessionActions: {
          canResumeSession: false,
          persistentResumeError:
            "The runtime did not confirm the continuation. Inspect the runtime and this session.",
        },
      }),
    );

    await harness.mount();

    expect(harness.getLatest().agentChatModel.thread.sessionAuxiliaryError).toContain(
      "The runtime did not confirm the continuation.",
    );

    await harness.unmount();
  });

  test("leaves an unconfirmed continuation failure to the Resume action while Resume is available", async () => {
    const harness = createHookHarness(
      createHookArgs({
        sessionActions: {
          canResumeSession: true,
          resumeSessionError:
            "The runtime did not confirm the continuation. Inspect the runtime and this session.",
          persistentResumeError:
            "The runtime did not confirm the continuation. Inspect the runtime and this session.",
        },
      }),
    );

    await harness.mount();

    const thread = harness.getLatest().agentChatModel.thread;
    expect(thread.interruptedTurnResume?.error).toBe(
      "The runtime did not confirm the continuation. Inspect the runtime and this session.",
    );
    expect(thread.sessionAuxiliaryError).toBeNull();

    await harness.unmount();
  });

  test("scrolls to bottom immediately when sending a message", async () => {
    const sendResolver = createRef<(value: boolean) => void>();
    const onSend = mock(
      () =>
        new Promise<AgentChatSendResult>((resolve) => {
          sendResolver.current = resolve;
        }),
    );
    const scrollToBottomOnSend = mock(() => {});

    const harness = createHookHarness(
      createHookArgs({
        sessionActions: {
          messageDelivery: createAgentChatSendFixture({ onSend }),
        },
      }),
    );

    await harness.mount();
    const state = harness.getLatest();
    state.agentChatModel.composer!.scrollToBottomOnSendRef.current = scrollToBottomOnSend;

    let sendPromise: Promise<AgentChatSendResult> | null = null;
    await act(async () => {
      sendPromise = state.agentChatModel.composer!.onSend(createComposerDraft("message"), "steer");
      await Promise.resolve();
    });

    expect(scrollToBottomOnSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);

    if (!sendResolver.current) {
      throw new Error("Expected pending send resolver");
    }
    sendResolver.current(true);
    await sendPromise;
    await harness.unmount();
  });

  test("keeps transcript visible while waiting for runtime readiness", async () => {
    const cachedSession = createSession("external-waiting", {
      messages: [
        {
          id: "assistant-cached",
          role: "assistant",
          content: "Cached transcript",
          timestamp: "2026-02-22T08:00:05.000Z",
        },
      ],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: cachedSession,
          sessionsForTask: [toAgentSessionSummary(cachedSession)],
          transcriptState: createSelectedSessionTranscriptStateFixture({ kind: "visible" }),
        },
        runtimeReadiness: {
          state: "checking",
        },
      }),
    );

    await harness.mount();

    const thread = harness.getLatest().agentChatModel.thread;
    expect(thread.isInteractionEnabled).toBe(false);
    expect(thread.transcript.notice).toBeNull();
    expect(
      thread.transcript.session ? sessionMessageAt(thread.transcript.session, 0)?.content : null,
    ).toBe("Cached transcript");

    await harness.unmount();
  });

  test("shows runtime loading instead of kickoff while selected session state is loading", async () => {
    const selectedSummary = toAgentSessionSummary(createSession("session-pending"));
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: null,
          sessionsForTask: [selectedSummary],
          transcriptState: createSelectedSessionTranscriptStateFixture({ kind: "runtime_waiting" }),
        },
        runtimeReadiness: {
          state: "checking",
        },
        sessionActions: {
          canUseKickoffPrompt: true,
          kickoffLabel: "Start Spec",
        },
      }),
    );

    await harness.mount();

    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("Runtime is starting");
    expect(html).not.toContain("Start Spec");

    await harness.unmount();
  });

  test("shows runtime loading instead of kickoff before selected session state is known", async () => {
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: null,
          sessionsForTask: [],
          transcriptState: createSelectedSessionTranscriptStateFixture({ kind: "runtime_waiting" }),
        },
        runtimeReadiness: {
          state: "checking",
        },
        sessionActions: {
          canUseKickoffPrompt: true,
          kickoffLabel: "Start Spec",
        },
      }),
    );

    await harness.mount();

    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("Runtime is starting");
    expect(html).not.toContain("Start Spec");

    await harness.unmount();
  });

  test("shows session loading instead of kickoff while session read model is resolving", async () => {
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: null,
          sessionsForTask: [],
          transcriptState: createSelectedSessionTranscriptStateFixture({
            kind: "session_loading",
            reason: "preparing",
          }),
        },
        sessionActions: {
          canUseKickoffPrompt: true,
          kickoffLabel: "Start Spec",
        },
      }),
    );

    await harness.mount();

    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("Loading session");
    expect(html).not.toContain("Start Spec");

    await harness.unmount();
  });

  test("does not mark session history loading during background history load when transcript can render", async () => {
    const cachedSession = createSession("external-history-loading", {
      messages: [
        {
          id: "assistant-cached",
          role: "assistant",
          content: "Cached transcript",
          timestamp: "2026-02-22T08:00:05.000Z",
        },
      ],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: cachedSession,
          sessionsForTask: summarizeSessions([cachedSession]),
          transcriptState: createSelectedSessionTranscriptStateFixture({ kind: "visible" }),
        },
      }),
    );

    await harness.mount();

    const thread = harness.getLatest().agentChatModel.thread;
    expect(thread.transcript.notice).toBeNull();
    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("Cached transcript");
    expect(html).not.toContain("Loading session");

    await harness.unmount();
  });

  test("offers a user-triggered retry when visible session history is incomplete", async () => {
    const loadedSession = createSession("external-history-failed", {
      messages: [
        {
          id: "assistant-cached",
          role: "assistant",
          content: "Cached transcript",
          timestamp: "2026-02-22T08:00:05.000Z",
        },
      ],
    });
    const loadAgentSessionHistory = mock(async () => loadedSession);
    const sessionActionsWithHistoryRetry = { loadAgentSessionHistory };
    const historyFailure = {
      code: "invalid_runtime_response" as const,
      summary: "Codex returned invalid conversation history.",
      detail: "Codex thread/turns/list response data[0] must be an object",
    };
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession,
          sessionsForTask: summarizeSessions([loadedSession]),
          transcriptState: createSelectedSessionTranscriptStateFixture({
            kind: "visible",
            historyFailure,
          }),
        },
        sessionActions: sessionActionsWithHistoryRetry,
      }),
    );

    await harness.mount();

    const notice = harness.getLatest().agentChatModel.thread.transcript.notice;
    expect(notice?.title).toBe("History may be incomplete");
    expect(notice?.action?.label).toBe("Retry");
    await act(async () => notice?.action?.onAction());
    expect(loadAgentSessionHistory).toHaveBeenCalledWith(toAgentSessionIdentity(loadedSession));

    await harness.unmount();
  });

  test("renders Planner subagent waiting-input state", async () => {
    const plannerSession = createSession("external-planner", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "planner",
      },
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      messages: [
        {
          id: "subagent-message",
          role: "assistant",
          content: "",
          timestamp: "2026-02-22T08:00:05.000Z",
          meta: {
            kind: "subagent" as const,
            partId: "subtask-a",
            correlationKey: "part:assistant-message:subtask-a",
            agent: "explorer",
            description: "Read omp.json file",
            prompt: "Read omp.json file",
            status: "running" as const,
            externalSessionId: "external-child",
            startedAtMs: 1_000,
          },
        },
      ],
    });
    const childSession = createSession("external-child", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingApprovals: [createPendingApproval("perm-child")],
    });
    const harness = createHookHarness(
      createHookArgs({
        sessions: [toAgentSessionSummary(plannerSession), toAgentSessionSummary(childSession)],
        selectedSessionCore: {
          role: "planner",
          loadedSession: plannerSession,
          sessionsForTask: [toAgentSessionSummary(plannerSession)],
        },
      }),
    );

    await harness.mount();

    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("explorer");
    expect(html).toContain("Waiting for input");

    await harness.unmount();
  });

  test("marks session history loading while history load blocks transcript rendering", async () => {
    const pendingSession = createSession("external-pending", {
      messages: [],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: pendingSession,
          sessionsForTask: summarizeSessions([pendingSession]),
          transcriptState: createSelectedSessionTranscriptStateFixture({
            kind: "session_loading",
            reason: "history",
          }),
        },
      }),
    );

    await harness.mount();

    expect(harness.getLatest().agentChatModel.thread.transcript.notice).toMatchObject({
      severity: "loading",
      title: "Loading session",
    });
    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );
    expect(html).toContain("Loading session");

    await harness.unmount();
  });

  test.each([
    ["spec", "spec"],
    ["planner", "plan"],
    ["build", "plan"],
    ["qa", "qaReport"],
  ] as const)("opens the %s session workflow artifact", async (role, code) => {
    const harness = createHookHarness(
      createHookArgs({
        artifactScope: { taskId: "task-1", workspaceId: "workspace-1" },
        selectedSessionCore: { role },
      }),
    );
    try {
      await harness.mount();
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "workflow",
        code,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the artifact choice until the user selects another role session", async () => {
    const artifactScope = { taskId: "task-1", workspaceId: "workspace-1" };
    const planner = createSession("planner-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "planner",
      },
    });
    const plannerArgs = createHookArgs({
      artifactScope,
      selectedSessionCore: { role: "planner", loadedSession: planner },
    });
    const harness = createHookHarness(plannerArgs);
    try {
      await harness.mount();
      await harness.run((state) => {
        state.taskExecutionDocumentPanelModel?.onSelectionChange({
          kind: "artifact",
          artifactId: "free-notes",
        });
      });
      const refreshedArgs = createHookArgs({
        artifactScope: { ...artifactScope },
        selectedSessionCore: {
          role: "planner",
          loadedSession: { ...planner, status: "idle" },
          selectedTask: createTaskCardFixture({ title: "Updated task title" }),
        },
      });
      await harness.update(refreshedArgs);
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "artifact",
        artifactId: "free-notes",
      });

      await harness.run((state) => {
        state.taskExecutionDocumentPanelModel?.onSelectionChange({ kind: "collection" });
      });
      await harness.update(refreshedArgs);
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "collection",
      });

      await harness.update(
        createHookArgs({
          artifactScope: { ...artifactScope },
          selectedSessionCore: { role: "qa" },
        }),
      );
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "workflow",
        code: "qaReport",
      });
      await harness.update(plannerArgs);
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "workflow",
        code: "plan",
      });

      await harness.run((state) => {
        state.taskExecutionDocumentPanelModel?.onSelectionChange({ kind: "collection" });
      });
      const anotherPlanner = createSession("planner-2", {
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "planner",
        },
      });
      await harness.update(
        createHookArgs({
          artifactScope: { ...artifactScope },
          selectedSessionCore: { role: "planner", loadedSession: anotherPlanner },
        }),
      );
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "workflow",
        code: "plan",
      });
    } finally {
      await harness.unmount();
    }
  });

  test.each([
    ["workspaceId", "workspace-2"],
    ["taskId", "task-2"],
  ] as const)("resets the artifact choice when %s changes", async (field, value) => {
    const artifactScope = { taskId: "task-1", workspaceId: "workspace-1" };
    const harness = createHookHarness(createHookArgs({ artifactScope }));
    try {
      await harness.mount();
      await harness.run((state) => {
        state.taskExecutionDocumentPanelModel?.onSelectionChange({
          kind: "artifact",
          artifactId: "old-workspace-notes",
        });
      });
      await harness.update(
        createHookArgs({
          artifactScope: { ...artifactScope, [field]: value },
          selectedSessionCore: { taskId: field === "taskId" ? value : "task-1" },
        }),
      );
      expect(harness.getLatest().taskExecutionDocumentPanelModel?.selection).toEqual({
        kind: "workflow",
        code: "spec",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the header model stable across approval-only session changes", async () => {
    const approvalSession = createSession("external-1", {
      status: "running",
      pendingApprovals: [
        {
          requestId: "p-1",
          requestType: "permission_grant" as const,
          title: `Approve permission: ${"shell"}`,
          summary: `Approval request for ${"shell"}.`,
          affectedPaths: ["rm -rf /tmp"],
          action: { name: "shell" },
          mutation: "mutating" as const,
          supportedReplyOutcomes: [
            "approve_once" as const,
            "approve_session" as const,
            "reject" as const,
          ],
        },
      ],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: approvalSession,
          sessionsForTask: summarizeSessions([approvalSession]),
        },
      }),
    );

    await harness.mount();
    const initialHeaderModel = harness.getLatest().agentStudioHeaderModel;

    const approvalSessionWithoutRequests = createSession("external-1", {
      status: "running",
      pendingApprovals: [],
    });

    await harness.update(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: approvalSessionWithoutRequests,
          sessionsForTask: summarizeSessions([approvalSessionWithoutRequests]),
        },
      }),
    );

    expect(harness.getLatest().agentStudioHeaderModel.workflowSteps[0]?.state.liveSession).toBe(
      "running",
    );
    expect(harness.getLatest().agentStudioHeaderModel).not.toBe(initialHeaderModel);
    await harness.unmount();
  });

  test("hides approval outcomes unsupported by the active runtime descriptor", async () => {
    const approvalSession = createSession("external-approval", {
      runtimeKind: "opencode",
      status: "running",
      pendingApprovals: [
        {
          requestId: "approval-turn",
          requestType: "runtime_tool" as const,
          title: "Approve runtime tool",
          summary: "Runtime asks for a turn-scoped tool approval.",
          tool: { name: "shell" },
          mutation: "mutating" as const,
          supportedReplyOutcomes: [
            "approve_once" as const,
            "approve_turn" as const,
            "reject" as const,
          ],
        },
      ],
    });
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          loadedSession: approvalSession,
          sessionsForTask: summarizeSessions([approvalSession]),
        },
      }),
    );

    await harness.mount();
    const html = renderToStaticMarkup(
      createAgentChatThreadElement(harness.getLatest().agentChatModel),
    );

    expect(html).toContain("Approve once");
    expect(html).toContain("Reject");
    expect(html).not.toContain("Approve for turn");
    expect(html).not.toContain("Approve for session");
    await harness.unmount();
  });

  test("tracks todo panel collapse state per loaded session identity", async () => {
    const sessionA = createSession("external-shared", {
      runtimeKind: "opencode",
      workingDirectory: "/repo/session-a",
    });
    const sessionB = createSession("external-shared", {
      runtimeKind: "codex",
      workingDirectory: "/repo/session-b",
    });
    const sharedOverrides: HookArgsOverrides = {
      selectedSessionCore: {},
      sessionActions: {
        isSessionWorking: false,
      },
      selectedSessionContextUsage: null,
    };

    const harness = createHookHarness(
      createHookArgs({
        ...sharedOverrides,
        selectedSessionCore: {
          ...sharedOverrides.selectedSessionCore,
          sessionsForTask: summarizeSessions([sessionA, sessionB]),
          loadedSession: sessionA,
        },
      }),
    );

    await harness.mount();
    expect(harness.getLatest().agentChatModel.thread.todoPanelCollapsed).toBe(true);

    await harness.run((state) => {
      state.agentChatModel.thread.onToggleTodoPanel();
    });
    expect(harness.getLatest().agentChatModel.thread.todoPanelCollapsed).toBe(false);

    await harness.update(
      createHookArgs({
        ...sharedOverrides,
        selectedSessionCore: {
          ...sharedOverrides.selectedSessionCore,
          sessionsForTask: summarizeSessions([sessionA, sessionB]),
          loadedSession: sessionB,
        },
      }),
    );
    expect(harness.getLatest().agentChatModel.thread.todoPanelCollapsed).toBe(true);

    await harness.run((state) => {
      state.agentChatModel.thread.onToggleTodoPanel();
    });
    expect(harness.getLatest().agentChatModel.thread.todoPanelCollapsed).toBe(false);

    await harness.update(
      createHookArgs({
        ...sharedOverrides,
        selectedSessionCore: {
          ...sharedOverrides.selectedSessionCore,
          sessionsForTask: summarizeSessions([sessionA, sessionB]),
          loadedSession: sessionA,
        },
      }),
    );
    expect(harness.getLatest().agentChatModel.thread.todoPanelCollapsed).toBe(false);

    await harness.unmount();
  });

  test("keeps thread model stable for input-only composer updates", async () => {
    const session = createSession("external-1");
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-empty"),
      },
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialState = harness.getLatest();
    const initialThreadModel = initialState.agentChatModel.thread;
    const initialComposerModel = initialState.agentChatModel.composer!;

    await harness.update({
      ...baseProps,
      composer: {
        ...baseProps.composer!,
        draftScope: draftScopeFixture("draft-update"),
      },
    });

    const nextState = harness.getLatest();
    expect(nextState.agentChatModel.thread).toBe(initialThreadModel);
    expect(nextState.agentChatModel.composer!).not.toBe(initialComposerModel);
    expect(nextState.agentChatModel.composer!.draftScope.key).toBe(
      agentStudioChatDraftScopeKey(
        baseProps.composer!.workspaceId,
        draftScopeFixture("draft-update"),
      ),
    );

    await harness.unmount();
  });

  test("keeps draft persistence stable for equivalent session identity objects", async () => {
    const session = createSession("external-1");
    const selectedSessionIdentity = toAgentSessionIdentity(session);
    const selectedSessionCore = {
      loadedSession: session,
      sessionsForTask: summarizeSessions([session]),
      selectedSessionIdentity,
    };
    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore,
      }),
    );

    await harness.mount();
    const initialPersistence = harness.getLatest().agentChatModel.composer!.draftScope.persistence;

    await harness.update(
      createHookArgs({
        selectedSessionCore: {
          ...selectedSessionCore,
          selectedSessionIdentity: { ...selectedSessionIdentity },
        },
      }),
    );

    expect(harness.getLatest().agentChatModel.composer!.draftScope.persistence).toBe(
      initialPersistence,
    );
    await harness.unmount();
  });

  test("keeps composer model stable for thread-only updates", async () => {
    const session = createSession("external-1");
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-thread-stable"),
      },
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialState = harness.getLatest();
    const initialThreadModel = initialState.agentChatModel.thread;
    const initialComposerModel = initialState.agentChatModel.composer!;

    await harness.run((state) => {
      state.agentChatModel.thread.onToggleTodoPanel();
    });

    const nextState = harness.getLatest();
    expect(nextState.agentChatModel.thread).not.toBe(initialThreadModel);
    expect(nextState.agentChatModel.composer!).toBe(initialComposerModel);
    expect(nextState.agentChatModel.thread.todoPanelCollapsed).toBe(false);

    await harness.unmount();
  });

  test("updates chat settings when showThinkingMessages changes without rebuilding thread or composer", async () => {
    const session = createSession("external-1");
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-thinking-toggle"),
      },
      chatSettings: createChatSettingsFixture(),
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialState = harness.getLatest();
    const initialThreadModel = initialState.agentChatModel.thread;
    const initialComposerModel = initialState.agentChatModel.composer!;

    await harness.update({
      ...baseProps,
      chatSettings: createChatSettingsFixture({ showThinkingMessages: true }),
    });

    const nextState = harness.getLatest();
    expect(nextState.agentChatModel.thread).toBe(initialThreadModel);
    expect(nextState.agentChatModel.composer!).toBe(initialComposerModel);
    expect(nextState.agentChatModel.chatSettings?.showThinkingMessages).toBe(true);

    await harness.unmount();
  });

  test("updates chat settings when file diff expansion default changes without rebuilding thread or composer", async () => {
    const session = createSession("external-1");
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-diff-toggle"),
      },
      chatSettings: createChatSettingsFixture(),
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialState = harness.getLatest();
    const initialThreadModel = initialState.agentChatModel.thread;
    const initialComposerModel = initialState.agentChatModel.composer!;

    await harness.update({
      ...baseProps,
      chatSettings: createChatSettingsFixture({ expandFileDiffsByDefault: false }),
    });

    const nextState = harness.getLatest();
    expect(nextState.agentChatModel.thread).toBe(initialThreadModel);
    expect(nextState.agentChatModel.composer!).toBe(initialComposerModel);
    expect(nextState.agentChatModel.chatSettings?.expandFileDiffsByDefault).toBe(false);

    await harness.unmount();
  });

  test("updates thread model for pending request maps without rebuilding composer", async () => {
    const session = createSession("external-1");
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: session,
        sessionsForTask: summarizeSessions([session]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-pending-maps"),
      },
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialState = harness.getLatest();
    const initialThreadModel = initialState.agentChatModel.thread;
    const initialComposerModel = initialState.agentChatModel.composer!;

    const approvalUpdateProps = {
      ...baseProps,
      selectedSession: {
        ...baseProps.selectedSession,
        pendingInput: {
          ...baseProps.selectedSession.pendingInput,
          approvals: {
            ...baseProps.selectedSession.pendingInput.approvals,
            isSubmittingByRequestId: {
              "perm-1": true,
            },
          },
        },
      },
    };
    await harness.update(approvalUpdateProps);

    const approvalState = harness.getLatest();
    const approvalThreadModel = approvalState.agentChatModel.thread;
    expect(approvalThreadModel).not.toBe(initialThreadModel);
    expect(approvalState.agentChatModel.composer!).toBe(initialComposerModel);
    expect(approvalThreadModel.isSubmittingApprovalByRequestId["perm-1"]).toBe(true);

    await harness.update({
      ...approvalUpdateProps,
      selectedSession: {
        ...approvalUpdateProps.selectedSession,
        pendingInput: {
          ...approvalUpdateProps.selectedSession.pendingInput,
          pendingQuestions: {
            ...approvalUpdateProps.selectedSession.pendingInput.pendingQuestions,
            isSubmittingByRequestId: {
              "q-1": true,
            },
          },
        },
      },
    });

    const questionState = harness.getLatest();
    expect(questionState.agentChatModel.thread).not.toBe(approvalThreadModel);
    expect(questionState.agentChatModel.composer!).toBe(initialComposerModel);
    expect(questionState.agentChatModel.thread.isSubmittingQuestionByRequestId["q-1"]).toBe(true);

    await harness.unmount();
  });

  test("derives subagent pending approval counts from all live session summaries", async () => {
    const parentSession = createSession("external-parent");
    const childWithApproval = createSession("external-child-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingApprovals: [
        createPendingApproval("perm-1"),
        createPendingApproval("perm-2", "shell", ["git status"]),
      ],
    });
    const childWithoutApproval = createSession("external-child-2", {
      pendingApprovals: [],
    });
    const harness = createHookHarness(
      createHookArgs({
        sessions: [
          toAgentSessionSummary(parentSession),
          toAgentSessionSummary(childWithApproval),
          toAgentSessionSummary(childWithoutApproval),
        ],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    await harness.mount();

    expect(
      harness.getLatest().agentChatModel.thread.subagentPendingApprovalCountBySessionKey,
    ).toEqual({
      [agentSessionIdentityKey(childWithApproval)]: 2,
    });

    await harness.unmount();
  });

  test("keys subagent pending approval counts by session identity", async () => {
    const parentSession = createSession("external-parent");
    const childWithApproval = createSession("session-child-runtime", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingApprovals: [createPendingApproval("perm-1")],
    });
    const harness = createHookHarness(
      createHookArgs({
        sessions: [toAgentSessionSummary(parentSession), toAgentSessionSummary(childWithApproval)],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    await harness.mount();

    const counts =
      harness.getLatest().agentChatModel.thread.subagentPendingApprovalCountBySessionKey ?? {};
    expect(counts[agentSessionIdentityKey(childWithApproval)]).toBe(1);

    await harness.unmount();
  });

  test("derives subagent pending approval counts from child session summaries", async () => {
    const parentSession = createSession("external-parent");
    const childSummary = toAgentSessionSummary(
      createSession("external-child-session", {
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "other-task",
          role: "spec",
        },
        pendingApprovals: [createPendingApproval("perm-1")],
      }),
    );
    const harness = createHookHarness(
      createHookArgs({
        sessions: [toAgentSessionSummary(parentSession), childSummary],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    await harness.mount();

    const counts =
      harness.getLatest().agentChatModel.thread.subagentPendingApprovalCountBySessionKey ?? {};
    expect(counts[agentSessionIdentityKey(childSummary)]).toBe(1);

    await harness.unmount();
  });

  test("keeps subagent pending approval counts unchanged when unrelated sessions change", async () => {
    const parentSession = createSession("external-parent");
    const childWithApproval = createSession("external-child-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingApprovals: [createPendingApproval("perm-1")],
    });
    const initialProps = createHookArgs({
      sessions: [toAgentSessionSummary(parentSession), toAgentSessionSummary(childWithApproval)],
      selectedSessionCore: {
        loadedSession: parentSession,
        sessionsForTask: [toAgentSessionSummary(parentSession)],
      },
    });
    const harness = createHookHarness(initialProps);

    await harness.mount();

    const initialCounts =
      harness.getLatest().agentChatModel.thread.subagentPendingApprovalCountBySessionKey;

    await harness.update(
      createHookArgs({
        sessions: [
          toAgentSessionSummary(parentSession),
          toAgentSessionSummary(childWithApproval),
          toAgentSessionSummary(
            createSession("external-child-2", {
              sessionAssociation: {
                kind: "workflow",
                workspaceId: "workspace-1",
                taskId: "other-task",
                role: "spec",
              },
              pendingApprovals: [],
            }),
          ),
        ],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    expect(
      harness.getLatest().agentChatModel.thread.subagentPendingApprovalCountBySessionKey,
    ).toEqual(initialCounts);

    await harness.unmount();
  });

  test("derives subagent pending question counts from all live session summaries", async () => {
    const parentSession = createSession("external-parent");
    const childWithQuestion = createSession("external-child-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingQuestions: [createPendingQuestion("question-1"), createPendingQuestion("question-2")],
    });
    const childWithoutQuestion = createSession("external-child-2", {
      pendingQuestions: [],
    });
    const harness = createHookHarness(
      createHookArgs({
        sessions: [
          toAgentSessionSummary(parentSession),
          toAgentSessionSummary(childWithQuestion),
          toAgentSessionSummary(childWithoutQuestion),
        ],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    await harness.mount();

    expect(
      harness.getLatest().agentChatModel.thread.subagentPendingQuestionCountBySessionKey,
    ).toEqual({
      [agentSessionIdentityKey(childWithQuestion)]: 2,
    });

    await harness.unmount();
  });

  test("derives subagent pending question counts from child session summaries", async () => {
    const parentSession = createSession("external-parent");
    const childSummary = toAgentSessionSummary(
      createSession("external-child-session", {
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "other-task",
          role: "spec",
        },
        pendingQuestions: [createPendingQuestion("question-1")],
      }),
    );
    const harness = createHookHarness(
      createHookArgs({
        sessions: [toAgentSessionSummary(parentSession), childSummary],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    await harness.mount();

    expect(
      harness.getLatest().agentChatModel.thread.subagentPendingQuestionCountBySessionKey,
    ).toEqual({
      [agentSessionIdentityKey(childSummary)]: 1,
    });

    await harness.unmount();
  });

  test("keeps subagent pending question counts unchanged when unrelated sessions change", async () => {
    const parentSession = createSession("external-parent");
    const childWithQuestion = createSession("external-child-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "other-task",
        role: "spec",
      },
      pendingQuestions: [createPendingQuestion("question-1")],
    });
    const initialProps = createHookArgs({
      sessions: [toAgentSessionSummary(parentSession), toAgentSessionSummary(childWithQuestion)],
      selectedSessionCore: {
        loadedSession: parentSession,
        sessionsForTask: [toAgentSessionSummary(parentSession)],
      },
    });
    const harness = createHookHarness(initialProps);

    await harness.mount();

    const initialCounts =
      harness.getLatest().agentChatModel.thread.subagentPendingQuestionCountBySessionKey;

    await harness.update(
      createHookArgs({
        sessions: [
          toAgentSessionSummary(parentSession),
          toAgentSessionSummary(childWithQuestion),
          toAgentSessionSummary(
            createSession("external-child-2", {
              sessionAssociation: {
                kind: "workflow",
                workspaceId: "workspace-1",
                taskId: "other-task",
                role: "spec",
              },
              pendingQuestions: [],
            }),
          ),
        ],
        selectedSessionCore: {
          loadedSession: parentSession,
          sessionsForTask: [toAgentSessionSummary(parentSession)],
        },
      }),
    );

    expect(
      harness.getLatest().agentChatModel.thread.subagentPendingQuestionCountBySessionKey,
    ).toEqual(initialCounts);

    await harness.unmount();
  });

  test("keeps composer identity tied to selected session instead of loaded session state", async () => {
    const initialSession = createSession("external-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      status: "running",
      workingDirectory: "/repo/selected-worktree",
    });
    const selectedSessionIdentity = toAgentSessionIdentity(initialSession);
    const baseProps = createHookArgs({
      selectedSessionCore: {
        selectedSessionIdentity,
        loadedSession: initialSession,
        sessionsForTask: summarizeSessions([initialSession]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-same-session"),
      },
      sessionActions: {
        isSessionWorking: true,
      },
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialComposerModel = harness.getLatest().agentChatModel.composer!;
    const selectedSessionKey = agentSessionIdentityKey(selectedSessionIdentity);

    const sameSessionIdNewRef = createSession("external-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      status: "running",
      workingDirectory: "/repo/stale-worktree",
    });
    await harness.update(
      createHookArgs({
        ...baseProps,
        selectedSessionCore: {
          selectedSessionIdentity,
          loadedSession: sameSessionIdNewRef,
          sessionsForTask: summarizeSessions([initialSession]),
        },
      }),
    );

    const nextComposerModel = harness.getLatest().agentChatModel.composer!;
    expect(initialComposerModel.displayedSessionKey).toBe(selectedSessionKey);
    expect(nextComposerModel.displayedSessionKey).toBe(selectedSessionKey);
    expect(nextComposerModel.isSessionWorking).toBe(initialComposerModel.isSessionWorking);
    expect(nextComposerModel.isWaitingInput).toBe(initialComposerModel.isWaitingInput);

    await harness.unmount();
  });

  test("updates composer model when a running session starts waiting for input", async () => {
    const initialSession = createSession("external-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      status: "running",
      pendingQuestions: [],
    });
    const baseProps = createHookArgs({
      selectedSessionCore: {
        loadedSession: initialSession,
        sessionsForTask: summarizeSessions([initialSession]),
      },
      composer: {
        draftScope: draftScopeFixture("draft-waiting-input"),
      },
      sessionActions: {
        isSessionWorking: true,
        isWaitingInput: false,
      },
    });
    const harness = createHookHarness(baseProps);

    await harness.mount();
    const initialComposerModel = harness.getLatest().agentChatModel.composer!;
    expect(initialComposerModel.isWaitingInput).toBe(false);

    const waitingSession = createSession("external-1", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
      status: "running",
      pendingQuestions: [
        {
          requestId: "question-1",
          questions: [
            {
              header: "Question",
              question: "Need input",
              options: [{ label: "Reply", description: "Provide input" }],
            },
          ],
        },
      ],
    });
    await harness.update(
      createHookArgs({
        ...baseProps,
        selectedSessionCore: {
          loadedSession: waitingSession,
          sessionsForTask: summarizeSessions([waitingSession]),
        },
        sessionActions: {
          ...baseProps.sessionActions,
          isSessionWorking: true,
          isWaitingInput: true,
        },
      }),
    );

    const nextComposerModel = harness.getLatest().agentChatModel.composer!;
    expect(nextComposerModel).not.toBe(initialComposerModel);
    expect(nextComposerModel.isWaitingInput).toBe(true);
    expect(nextComposerModel.waitingInputPlaceholder).toBe(
      "Answer the pending question above to continue",
    );

    await harness.unmount();
  });

  test("treats unavailable selected role as read-only when no kickoff is available", async () => {
    const unavailablePlannerTask = createTaskCardFixture({
      status: "open",
      agentWorkflows: {
        spec: { required: true, canSkip: false, available: true, completed: true },
        planner: { required: true, canSkip: false, available: false, completed: false },
        build: { required: true, canSkip: false, available: false, completed: false },
        qa: { required: true, canSkip: false, available: false, completed: false },
      },
    });

    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          role: "planner",
          selectedTask: unavailablePlannerTask,
          loadedSession: null,
          sessionsForTask: [],
        },
        sessionActions: {
          canUseKickoffPrompt: false,
          isSessionWorking: false,
        },
      }),
    );

    await harness.mount();

    const state = harness.getLatest();
    expect(state.agentChatModel.thread.emptyState?.actionLabel).toBeUndefined();
    expect(state.agentChatModel.composer!.isReadOnly).toBe(true);
    expect(state.agentChatModel.composer!.readOnlyReason).toContain("Planner is unavailable");

    await harness.unmount();
  });

  test("keeps existing session composer and stop control enabled when role is unavailable", async () => {
    const unavailablePlannerTask = createTaskCardFixture({
      status: "open",
      agentWorkflows: {
        spec: { required: true, canSkip: false, available: true, completed: true },
        planner: { required: true, canSkip: false, available: false, completed: false },
        build: { required: true, canSkip: false, available: false, completed: false },
        qa: { required: true, canSkip: false, available: false, completed: false },
      },
    });
    const runningPlannerSession = createSession("external-plan", {
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "planner",
      },
      status: "running",
    });

    const harness = createHookHarness(
      createHookArgs({
        selectedSessionCore: {
          role: "planner",
          selectedTask: unavailablePlannerTask,
          loadedSession: runningPlannerSession,
          sessionsForTask: summarizeSessions([runningPlannerSession]),
        },
        sessionActions: {
          canStopSession: true,
          isSessionWorking: true,
        },
      }),
    );

    await harness.mount();

    const state = harness.getLatest();
    expect(state.agentChatModel.composer!.isReadOnly).toBe(false);
    expect(state.agentChatModel.composer!.readOnlyReason).toBeNull();
    expect(state.agentChatModel.composer!.canStopSession).toBe(true);

    await harness.unmount();
  });
});
