import { buildModel } from "./agent-chat-composer-test-helpers";
import { describe, expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import {
  buildEmptyTranscript,
  buildSessionTranscript,
  presentRegularToolCall,
} from "./agent-chat-test-fixtures";
import { useAgentChatSurfaceModel } from "./use-agent-chat-surface-model";
import { sessionIdentityFixture } from "@openducktor/frontend-core/test-support/runner-fixture";

const RUNTIME_PRESENTATION = {
  runtimeKind: "opencode" as const,
  presentToolCall: presentRegularToolCall,
  supportedApprovalReplyOutcomes: null,
  supportsRunningCommandOutput: false,
};

describe("useAgentChatSurfaceModel", () => {
  test("models a non-workflow chat from caller-owned inputs without app providers", () => {
    const transcriptTarget = sessionIdentityFixture("standalone-session");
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
    const transcript = buildSessionTranscript(session, {
      target: transcriptTarget,
      displayedSessionKey: "standalone-session",
    });

    const rendered = renderHook(() =>
      useAgentChatSurfaceModel({
        transcript,
        chatSettings: createChatSettingsFixture(),
        sessionAuxiliaryError: null,
        interactionEnabled: true,
        runtimePresentation: RUNTIME_PRESENTATION,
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
    expect(rendered.result.current.thread.runtimePresentation).toBe(RUNTIME_PRESENTATION);
    expect(rendered.result.current.thread.isInteractionEnabled).toBe(true);
    expect(rendered.result.current.thread.canSubmitQuestionAnswers).toBe(true);
    expect(rendered.result.current.thread.canReplyToApprovals).toBe(true);
    rendered.unmount();
  });

  test("connects the composer to the transcript without rebuilding its model on transcript updates", () => {
    const transcriptTarget = sessionIdentityFixture("standalone-session");
    const sendSteps: string[] = [];
    const composer = buildModel({
      displayedSessionKey: "standalone-session",
      delivery: {
        onSend: async () => {
          sendSteps.push("send");
          return true;
        },
      },
    });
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
          runtimePresentation: RUNTIME_PRESENTATION,
          emptyState: null,
          pendingApprovalRequests: [],
          pendingQuestionRequests: [],
          todos: [],
          pendingQuestions,
          approvals,
          composer,
        }),
      { initialProps: { transcript: emptyTranscript } },
    );

    const initialComposer = rendered.result.current.composer;
    rendered.result.current.thread.scrollToBottomOnSendRef.current = () =>
      void sendSteps.push("scroll");
    void initialComposer?.delivery.onSend({ segments: [], attachments: [] }, "default");
    expect(sendSteps).toEqual(["scroll", "send"]);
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
