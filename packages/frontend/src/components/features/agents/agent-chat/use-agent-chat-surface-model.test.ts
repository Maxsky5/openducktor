import { describe, expect, spyOn, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import {
  buildEmptyTranscript,
  buildModelSelection,
  buildSessionTranscript,
  presentRegularToolCall,
} from "./agent-chat-test-fixtures";
import type { AgentChatComposerConfig } from "./use-agent-chat-composer-model";
import { invokeStopAgentSession, useAgentChatSurfaceModel } from "./use-agent-chat-surface-model";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const sessionIdentity = (externalSessionId: string): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode",
  workingDirectory: `/repo/worktrees/${externalSessionId}`,
});

describe("invokeStopAgentSession", () => {
  test("invokes stop and registers a local rejection handler", () => {
    const stopCalls: AgentSessionIdentity[] = [];
    const stopPromise = new Promise<void>(() => {});
    const catchSpy = spyOn(stopPromise, "catch");

    const result = invokeStopAgentSession(sessionIdentity("session-1"), (session) => {
      stopCalls.push(session);
      return stopPromise;
    });

    expect(result).toBeUndefined();
    expect(stopCalls).toEqual([sessionIdentity("session-1")]);
    const rejectionHandler = catchSpy.mock.calls[0]?.[0];
    expect(rejectionHandler).toBeFunction();
    if (!rejectionHandler) {
      throw new Error("Expected stop rejection handler to be registered");
    }
    expect(rejectionHandler(new Error("stop failed"))).toBeUndefined();
  });

  test("does nothing when no session or stop operation is available", () => {
    const stopCalls: AgentSessionIdentity[] = [];
    const stopSession = async (session: AgentSessionIdentity): Promise<void> => {
      stopCalls.push(session);
    };

    expect(invokeStopAgentSession(null, stopSession)).toBeUndefined();
    expect(invokeStopAgentSession(sessionIdentity("session-1"), undefined)).toBeUndefined();

    expect(stopCalls).toEqual([]);
  });
});

describe("useAgentChatSurfaceModel", () => {
  test("models a non-workflow chat from caller-owned inputs without app providers", () => {
    const transcriptTarget = sessionIdentity("standalone-session");
    const interruptedTurnResume = {
      isPending: false,
      error: null,
      onResume: () => {},
      onCancelAutoResume: async () => {},
    };
    const session = {
      ...transcriptTarget,
      activityState: null,
      runtimeStatusMessage: null,
      pendingQuestions: [],
      messages: createSessionMessagesState(transcriptTarget.externalSessionId),
    };
    const runtimePresentation = {
      runtimeKind: "opencode" as const,
      presentToolCall: presentRegularToolCall,
      supportedApprovalReplyOutcomes: null,
      supportsRunningCommandOutput: false,
    };
    const transcript = {
      kind: "session" as const,
      session,
      target: transcriptTarget,
      workspaceId: "workspace-1",
      displayedSessionKey: "standalone-session",
      shouldResetWindow: false as const,
      notice: null,
    };

    const rendered = renderHook(() =>
      useAgentChatSurfaceModel({
        transcript,
        chatSettings: createChatSettingsFixture(),
        sessionAuxiliaryError: null,
        interactionEnabled: true,
        runtimePresentation,
        emptyState: {
          title: "Connect this chat",
          actionLabel: "Connect",
          onAction: () => {},
        },
        pendingApprovalRequests: [],
        pendingQuestionRequests: [],
        todos: [],
        pendingQuestions: {
          canSubmit: true,
          isSubmittingByRequestId: {},
          onSubmit: async () => {},
        },
        approvals: {
          canReply: true,
          isSubmittingByRequestId: {},
          errorByRequestId: {},
          onReply: async () => {},
        },
        interruptedTurnResume,
      }),
    );

    expect(rendered.result.current.thread.transcript).toBe(transcript);
    expect(rendered.result.current.thread.interruptedTurnResume).toBe(interruptedTurnResume);
    expect(rendered.result.current.thread.runtimePresentation).toBe(runtimePresentation);
    expect(rendered.result.current.thread.isInteractionEnabled).toBe(true);
    expect(rendered.result.current.thread.canSubmitQuestionAnswers).toBe(true);
    expect(rendered.result.current.thread.canReplyToApprovals).toBe(true);
    rendered.unmount();
  });

  test("exposes a stable conversation message getter on composer without rebuilding the composer model on transcript updates", () => {
    const transcriptTarget = sessionIdentity("standalone-session");
    const runtimePresentation = {
      runtimeKind: "opencode" as const,
      presentToolCall: presentRegularToolCall,
      supportedApprovalReplyOutcomes: null,
      supportsRunningCommandOutput: false,
    };
    const composerConfig: AgentChatComposerConfig = {
      displayedSessionKey: "standalone-session",
      selectedSession: transcriptTarget,
      isSessionWorking: false,
      isWaitingInput: false,
      waitingInputPlaceholder: null,
      steerBlockedReason: null,
      runningTurnModel: null,
      messageQueue: null,
      goalRow: null,
      goalRowScope: null,
      backgroundTasks: null,
      canStopSession: false,
      isResumingSession: false,
      stopAgentSession: async () => {},
      isReadOnly: false,
      readOnlyReason: null,
      draftScope: { key: "standalone-session", persistence: null },
      typedGoalIsCommand: false,
      onSend: async () => true,
      isSending: false,
      isStarting: false,
      contextUsage: null,
      selectedModelSelection: buildModelSelection(),
      speed: null,
      isSelectionCatalogLoading: false,
      supportsAttachments: false,
      supportsSlashCommands: false,
      supportsFileSearch: false,
      supportsSkillReferences: false,
      supportsSubagentReferences: false,
      slashCommandCatalog: null,
      slashCommands: [],
      slashCommandsError: null,
      isSlashCommandsLoading: false,
      isMcpPromptsLoading: false,
      retrySlashCommands: null,
      skillCatalog: null,
      skills: [],
      skillsError: null,
      isSkillsLoading: false,
      retrySkills: null,
      subagentCatalog: null,
      subagents: [],
      subagentsError: null,
      isSubagentsLoading: false,
      retrySubagents: null,
      onCatalogMenuOpen: () => {},
      searchFiles: async () => [],
      pullRequestSource: null,
      sessionMentionScope: null,
      agentOptions: [],
      modelPicker: {
        runtimes: [],
        value: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
        selectionPolicy: { kind: "editable" },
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
    };
    const emptyTranscript = buildEmptyTranscript();
    const firstMessage = {
      id: "u-1",
      role: "user" as const,
      content: "First prompt",
      timestamp: "2026-12-03T10:00:00.000Z",
    };
    const secondMessage = {
      id: "u-2",
      role: "user" as const,
      content: "Second prompt",
      timestamp: "2026-12-03T10:01:00.000Z",
    };
    const firstMessages = createSessionMessagesState(
      transcriptTarget.externalSessionId,
      [firstMessage],
      1,
    );
    const secondMessages = createSessionMessagesState(
      transcriptTarget.externalSessionId,
      [firstMessage, secondMessage],
      2,
    );
    const sessionTranscript = (messages: typeof firstMessages): AgentChatTranscriptPresentation =>
      buildSessionTranscript(
        {
          ...transcriptTarget,
          activityState: null,
          runtimeStatusMessage: null,
          pendingQuestions: [],
          messages,
        },
        { displayedSessionKey: "standalone-session" },
      );
    const chatSettings = createChatSettingsFixture();
    const pendingQuestions = {
      canSubmit: true,
      isSubmittingByRequestId: {},
      onSubmit: async () => {},
    };
    const approvals = {
      canReply: true,
      isSubmittingByRequestId: {},
      errorByRequestId: {},
      onReply: async () => {},
    };

    type SurfaceModelHookProps = { transcript: AgentChatTranscriptPresentation };
    const rendered = renderHook<ReturnType<typeof useAgentChatSurfaceModel>, SurfaceModelHookProps>(
      ({ transcript }) =>
        useAgentChatSurfaceModel({
          transcript,
          chatSettings,
          sessionAuxiliaryError: null,
          interactionEnabled: true,
          runtimePresentation,
          emptyState: null,
          pendingApprovalRequests: [],
          pendingQuestionRequests: [],
          todos: [],
          pendingQuestions,
          approvals,
          composer: composerConfig,
        }),
      { initialProps: { transcript: emptyTranscript } },
    );

    const initialComposer = rendered.result.current.composer;
    const readMessages = initialComposer?.readConversationMessages;
    expect(readMessages).toBeFunction();
    expect(readMessages?.()).toEqual([]);

    rendered.rerender({ transcript: sessionTranscript(firstMessages) });
    expect(rendered.result.current.composer).toBe(initialComposer);
    expect(readMessages?.().map((message) => message.id)).toEqual(["u-1"]);

    rendered.rerender({ transcript: sessionTranscript(secondMessages) });
    expect(rendered.result.current.composer).toBe(initialComposer);
    expect(readMessages?.().map((message) => message.id)).toEqual(["u-1", "u-2"]);

    rendered.unmount();
  });
});
