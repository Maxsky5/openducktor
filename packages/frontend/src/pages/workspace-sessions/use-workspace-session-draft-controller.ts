import type { AgentMessageSubmitMode, WorkspaceSession } from "@openducktor/contracts";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { WorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useWorkspaceChatSettings } from "@openducktor/frontend-core/queries/use-workspace-chat-settings";
import { resolveDraftMcpTarget } from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import { useWorkspaceSessionDraftCore } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { waitForFirstMessage } from "@openducktor/frontend-core/sessions/startup/first-message-outcome";
import { sessionDraftStartFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { type ReactNode, useCallback, useMemo } from "react";
import { usePendingSendContext } from "@/features/agent-chat-composer/use-pending-send-context";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import type { SessionMcpControlProps } from "@/components/features/agents/session-mcp/session-mcp-control";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useWorkspaceDraftRunner } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-draft-runner";
import { useCreateModelPickerProps } from "./use-workspace-session-model-picker";
import { useNewDraftComposerModel } from "./workspace-session-chat-composer";

export type WorkspaceSessionDraftViewProps = {
  workspace: ActiveWorkspace;
  draft: WorkspaceSessionDraft;
  /** Null hides the panel buttons, for a host that runs no tools for a draft. */
  viewControls: ReactNode;
  /** The slot of the page header above the panels, or null until the page mounts it. */
  headerSlot: HTMLElement | null;
  /** The host keeps the panels of the draft for its session, under the ID of the draft. */
  supportsTools: boolean;
  onDiscard: () => void;
  onSwitchWorkspace?: ((workspaceId: string) => void) | undefined;
  /**
   * Runs `apply`, which moves the draft to another runner. It first closes the terminals and the
   * pages of the draft, and asks when the user would lose work.
   */
  onSwitchRunner: (apply: () => void) => void;
  onSavedRecord: (
    record: WorkspaceSession,
    startupAttemptId: string,
    draftId: string,
  ) => boolean | void;
};

export function useWorkspaceSessionDraftController({
  workspace,
  draft,
  supportsTools,
  onSwitchRunner,
  onSavedRecord,
}: Pick<
  WorkspaceSessionDraftViewProps,
  "workspace" | "draft" | "supportsTools" | "onSwitchRunner" | "onSavedRecord"
>) {
  const { choice, selectRunner, checkout, target } = useWorkspaceDraftRunner(workspace, draft);
  const core = useWorkspaceSessionDraftCore({
    target,
    draft,
    runnerBlockedReason: choice.reason,
    reserveSessionId: supportsTools,
  });
  const { startupAttempts } = useClientConnection();
  const { runnerId } = choice;
  const switchRunner = useCallback(
    (nextRunnerId: string) => {
      if (nextRunnerId === runnerId) selectRunner(nextRunnerId);
      else onSwitchRunner(() => selectRunner(nextRunnerId));
    },
    [onSwitchRunner, runnerId, selectRunner],
  );
  const { chatSettings, chatSettingsError, retryChatSettingsLoad } = useWorkspaceChatSettings({
    hasWorkspace: true,
  });
  const picker = useCreateModelPickerProps(core.model, choice.reason);

  const { actions, composerPersistence, promptInput, startup, validation } = core;

  const sendMessage = useCallback(
    async (messageComposer: AgentChatComposerDraft): Promise<AgentChatSendResult> => {
      const outcome = await actions.submit({
        // The draft keeps the text of the user, without the pending items, until the host saves it.
        submittedComposer: composerPersistence.hydrate(),
        messageComposer,
        onSavedRecord: (record, startupAttemptId) => {
          onSavedRecord(record, startupAttemptId, draft.id);
        },
      });
      if (outcome === null) return false;
      if (!outcome.error) return true;
      // Retry sends the same message, so the pending items follow the start and not this request.
      return {
        kind: "handoff_pending",
        settled: waitForFirstMessage(startupAttempts, outcome.startupAttemptId),
      };
    },
    [actions, composerPersistence, draft.id, onSavedRecord, startupAttempts],
  );
  const { workspaceId } = workspace;
  const commentOwner = useMemo(
    () => ({ kind: "workspace_session" as const, workspaceId, sessionId: draft.id }),
    [draft.id, workspaceId],
  );
  const pendingSend = usePendingSendContext({
    owner: commentOwner,
    // A draft has no transcript, so it has no citations.
    citationOwner: null,
    workingDirectory: checkout && sessionDraftStartFolder(draft, checkout.repoPath),
    onSend: sendMessage,
    visibility: documentVisibility,
  });
  const { onSend: sendWithPendingItems } = pendingSend;
  const handleSend = useCallback(
    async (message: AgentChatComposerDraft, mode: AgentMessageSubmitMode): Promise<boolean> =>
      (await sendWithPendingItems(message, mode)) === true,
    [sendWithPendingItems],
  );

  const pullRequestSource = useMemo(
    () =>
      checkout && {
        workspace: { workspaceId: workspace.workspaceId, targetRunnerId: checkout.runnerId },
      },
    [workspace.workspaceId, checkout],
  );
  const draftMcpTarget = useMemo(() => resolveDraftMcpTarget(draft.options), [draft.options]);
  const { onChangeMcpServerOverrides, options: effectiveDraftOptions } = core.optionsModel;
  const mcpControl = useMemo<SessionMcpControlProps>(
    () => ({
      mode: "editable",
      workspace: target,
      runtimeKind: picker.runtimeKind,
      runtimeProfileId: core.model.runtimeProfileId ?? undefined,
      target: draftMcpTarget,
      overrides: effectiveDraftOptions.mcpServerOverrides,
      onChangeOverrides: onChangeMcpServerOverrides,
      disabled: !choice.ready || startup.isStarting || startup.showingTranscript,
    }),
    [
      choice.ready,
      core.model.runtimeProfileId,
      draftMcpTarget,
      effectiveDraftOptions.mcpServerOverrides,
      onChangeMcpServerOverrides,
      picker.runtimeKind,
      startup.isStarting,
      startup.showingTranscript,
      target,
    ],
  );
  const composerModel = useNewDraftComposerModel({
    displayedSessionKey: `workspace-draft:${draft.id}`,
    pullRequestSource,
    startup,
    validation,
    draftPersistence: composerPersistence,
    onSend: handleSend,
    picker,
    promptInput,
    sessionMentionScope: core.sessionMentionScope,
    pendingSend,
  });

  const { refetch: refetchRepoConfig } = core.optionsModel.repoConfig;
  const retryRepoConfig = useCallback((): void => {
    void refetchRepoConfig();
  }, [refetchRepoConfig]);

  return {
    composerModel,
    choice,
    selectRunner: switchRunner,
    mcpControl,
    optionsModel: core.optionsModel,
    startup,
    chatSettings: {
      value: chatSettings,
      error: chatSettingsError,
      onRetry: retryChatSettingsLoad,
    },
    banners: {
      // The bar already tells that the runner is offline.
      repoConfigError: choice.ready ? core.optionsModel.repoConfig.error : null,
      onRetryRepoConfig: retryRepoConfig,
      preSaveError: core.hostValidationError ? null : core.preSaveError,
    },
  };
}
