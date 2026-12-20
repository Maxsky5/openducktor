import type { HandoffLink } from "@openducktor/contracts";
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import type { AgentSessionTodoItem } from "@openducktor/core";
import { useMemo } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { runtimeReadinessTargetForRuntime } from "@openducktor/frontend-core/lib/runtime-readiness";
import { useRuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  useAgentSession,
  useAgentSessionVisiblePendingInput,
} from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useRuntimeModelCatalogQuery } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { useWorkspaceChatSettings } from "@openducktor/frontend-core/queries/use-workspace-chat-settings";
import { deriveAgentChatReadiness } from "@openducktor/frontend-core/sessions/send/agent-chat-readiness";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { resolveAgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-presentation";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useAgentChatSurfaceModel } from "../use-agent-chat-surface-model";
import { deriveRuntimeTranscriptSurfaceState } from "@openducktor/frontend-core/sessions/readonly-transcript/runtime-transcript-surface-state";
import { useRuntimeTranscriptInteractions } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-interactions";
import { useRuntimeTranscriptSessionHistory } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-session-history";

const EMPTY_TODOS = Object.freeze(new Array<AgentSessionTodoItem>());

type UseSessionTranscriptSurfaceModelArgs = {
  isOpen: boolean;
  links?: readonly HandoffLink[] | undefined;
  workspaceId: string | null;
  target: AgentSessionTranscriptTarget | null;
};

export function useSessionTranscriptSurfaceModel({
  isOpen,
  links,
  workspaceId,
  target,
}: UseSessionTranscriptSurfaceModelArgs) {
  const hasWorkspace = workspaceId !== null;
  const liveSession = useAgentSession(isOpen ? target : null);
  const visiblePendingInput = useAgentSessionVisiblePendingInput(isOpen ? target : null);
  const { loadRepoRuntimeCatalog, runtimeDefinitions } = useRuntimeDefinitionsContext();
  const { chatSettings, chatSettingsError } = useWorkspaceChatSettings({
    hasWorkspace,
  });

  const runtimeReadiness = useRuntimeReadiness({
    hasWorkspace,
    runtimeTarget: runtimeReadinessTargetForRuntime(
      target?.runtimeKind ?? null,
      target?.runtimeProfileId,
    ),
  });
  const { refreshChecks: refreshRuntimeChecks } = runtimeReadiness;

  const sessionHistory = useRuntimeTranscriptSessionHistory({
    isOpen,
    workspaceId,
    target,
    runtimeReadinessState: runtimeReadiness.state,
    liveSession,
  });
  const transcriptInteractions = useRuntimeTranscriptInteractions({
    target,
    hasLiveSession: sessionHistory.interactionSession !== null,
    pendingApprovalRequests: visiblePendingInput.pendingApprovals,
    pendingQuestionRequests: visiblePendingInput.pendingQuestions,
    isRuntimeReady: runtimeReadiness.state === "ready",
    replyAgentApproval: sessionHistory.replyAgentApproval,
    answerAgentQuestion: sessionHistory.answerAgentQuestion,
    sessionScope: target?.sessionScope ?? null,
  });

  const transcriptSurfaceState = deriveRuntimeTranscriptSurfaceState({
    transcriptState: sessionHistory.transcriptState,
    chatSettingsError,
  });
  const sessionKey = target ? agentSessionIdentityKey(target) : null;
  const runtimeRef =
    workspaceId && target
      ? {
          runnerId: target.runnerId,
          workspaceId,
          runtimeKind: target.runtimeKind,
          runtimeProfileId: target.runtimeProfileId,
          workingDirectory: target.workingDirectory,
        }
      : null;
  const modelCatalog = useRuntimeModelCatalogQuery({
    runtimeRef,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  const runtimeBlockedAction = useMemo(
    () => ({
      label: "Recheck",
      onAction: () => {
        void refreshRuntimeChecks();
      },
      disabled: runtimeReadiness.isLoadingChecks,
      isPending: runtimeReadiness.isLoadingChecks,
    }),
    [refreshRuntimeChecks, runtimeReadiness.isLoadingChecks],
  );
  const failedTranscriptAction = useMemo(
    () =>
      sessionHistory.retryHistory
        ? {
            label: "Retry",
            onAction: sessionHistory.retryHistory,
            disabled: sessionHistory.isRetryingHistory,
            isPending: sessionHistory.isRetryingHistory,
          }
        : null,
    [sessionHistory.isRetryingHistory, sessionHistory.retryHistory],
  );
  const failedCatalogSurfaceAction = useMemo(
    () =>
      sessionHistory.retrySkills
        ? {
            label: "Retry",
            onAction: sessionHistory.retrySkills,
            disabled: sessionHistory.isRetryingSkills,
            isPending: sessionHistory.isRetryingSkills,
          }
        : null,
    [sessionHistory.isRetryingSkills, sessionHistory.retrySkills],
  );
  const catalogSurfaceFailure = useMemo(
    () =>
      sessionHistory.skillSurfaceError === null
        ? null
        : { message: sessionHistory.skillSurfaceError, action: failedCatalogSurfaceAction },
    [failedCatalogSurfaceAction, sessionHistory.skillSurfaceError],
  );
  const chatReadiness = useMemo(
    () =>
      deriveAgentChatReadiness({
        transcriptState: sessionHistory.transcriptState,
        runtimeReadiness: {
          state: runtimeReadiness.state,
          message: runtimeReadiness.message,
        },
        runtimeBlockedAction,
        failedTranscriptAction,
        catalogSurfaceFailure,
      }),
    [
      catalogSurfaceFailure,
      failedTranscriptAction,
      runtimeBlockedAction,
      runtimeReadiness.message,
      runtimeReadiness.state,
      sessionHistory.transcriptState,
    ],
  );
  const runtimePresentation = useMemo(
    () =>
      resolveAgentChatRuntimePresentation({
        runtimeDefinitions,
        runtimeKind: target?.runtimeKind ?? null,
      }),
    [runtimeDefinitions, target?.runtimeKind],
  );
  const transcriptSession = useRuntimeHandoffTranscript({
    session: sessionHistory.session,
    workspaceId,
    scope: target?.sessionScope ?? null,
    links,
  });
  const transcript = useMemo(
    () =>
      resolveAgentChatTranscriptPresentation({
        workspaceId,
        sessionKey,
        session: transcriptSession,
        target,
        state: sessionHistory.transcriptState,
        notice: chatReadiness.transcriptNotice,
      }),
    [
      workspaceId,
      chatReadiness.transcriptNotice,
      transcriptSession,
      sessionHistory.transcriptState,
      sessionKey,
      target,
    ],
  );

  const model = useAgentChatSurfaceModel({
    modelCatalog: modelCatalog.catalog,
    transcript,
    chatSettings,
    sessionAuxiliaryError: transcriptSurfaceState.auxiliaryError,
    interactionEnabled: chatReadiness.interactionEnabled,
    runtimePresentation,
    emptyState: transcriptSurfaceState.emptyState,
    pendingApprovalRequests: transcriptInteractions.pendingApprovalRequests,
    pendingQuestionRequests: transcriptInteractions.pendingQuestionRequests,
    todos: EMPTY_TODOS,
    pendingQuestions: transcriptInteractions.pendingQuestions,
    approvals: transcriptInteractions.approvals,
    onLoadEarlierHistory: sessionHistory.loadEarlierHistory,
  });

  return model;
}
