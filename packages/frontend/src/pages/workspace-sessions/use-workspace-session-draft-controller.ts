import type { AgentMessageSubmitMode, WorkspaceSession } from "@openducktor/contracts";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { WorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useWorkspaceChatSettings } from "@openducktor/frontend-core/queries/use-workspace-chat-settings";
import { resolveDraftMcpTarget } from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import { useWorkspaceSessionDraftCore } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { useCallback, useMemo, useState } from "react";
import type { SessionMcpControlProps } from "@/components/features/agents/session-mcp/session-mcp-control";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useRequiredWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { useCreateModelPickerProps } from "./use-workspace-session-model-picker";
import { useNewDraftComposerModel } from "./workspace-session-chat-composer";

export type WorkspaceSessionDraftViewProps = {
  workspace: ActiveWorkspace;
  draft: WorkspaceSessionDraft;
  onDiscard: () => void;
  onSwitchWorkspace?: ((workspaceId: string) => void) | undefined;
  onSavedRecord: (
    record: WorkspaceSession,
    startupAttemptId: string,
    draftId: string,
  ) => boolean | void;
};

export function useWorkspaceSessionDraftController({
  workspace,
  draft,
  onDiscard,
  onSavedRecord,
}: Omit<WorkspaceSessionDraftViewProps, "onSwitchWorkspace">) {
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

  // The sessions page shows a draft only for a workspace with a checkout.
  const checkout = useRequiredWorkspaceCheckout(workspace);
  const core = useWorkspaceSessionDraftCore({ checkout, draft });
  const { chatSettings, chatSettingsError, retryChatSettingsLoad } = useWorkspaceChatSettings({
    hasWorkspace: true,
  });
  const picker = useCreateModelPickerProps(core.model);

  const { actions, composerPersistence, promptInput, startup, validation } = core;

  const handleSend = useCallback(
    async (
      submittedComposer: AgentChatComposerDraft,
      _mode: AgentMessageSubmitMode,
    ): Promise<AgentChatSendResult> => {
      const outcome = await actions.submit({
        submittedComposer,
        onSavedRecord: (record, startupAttemptId) => {
          onSavedRecord(record, startupAttemptId, draft.id);
        },
      });
      return outcome !== null && !outcome.error;
    },
    [actions, draft.id, onSavedRecord],
  );

  const pullRequestSource = useMemo(
    () => ({ workspace: { workspaceId: workspace.workspaceId } }),
    [workspace.workspaceId],
  );
  const draftMcpTarget = useMemo(() => resolveDraftMcpTarget(draft.options), [draft.options]);
  const { onChangeMcpServerOverrides, options: effectiveDraftOptions } = core.optionsModel;
  const mcpControl = useMemo<SessionMcpControlProps>(
    () => ({
      mode: "editable",
      workspace: checkout,
      runtimeKind: picker.runtimeKind,
      runtimeProfileId: core.model.runtimeProfileId ?? undefined,
      target: draftMcpTarget,
      overrides: effectiveDraftOptions.mcpServerOverrides,
      onChangeOverrides: onChangeMcpServerOverrides,
      disabled: startup.isStarting || startup.showingTranscript,
    }),
    [
      checkout,
      core.model.runtimeProfileId,
      draftMcpTarget,
      effectiveDraftOptions.mcpServerOverrides,
      onChangeMcpServerOverrides,
      picker.runtimeKind,
      startup.isStarting,
      startup.showingTranscript,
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
  });

  const handleDiscardClick = useCallback(() => {
    if (actions.discardPolicy === "blocked") return;
    if (actions.discardPolicy === "immediate") {
      onDiscard();
      return;
    }
    setDiscardConfirmOpen(true);
  }, [actions.discardPolicy, onDiscard]);

  const { refetch: refetchRepoConfig } = core.optionsModel.repoConfig;
  const retryRepoConfig = useCallback((): void => {
    void refetchRepoConfig();
  }, [refetchRepoConfig]);

  return {
    composerModel,
    mcpControl,
    optionsModel: core.optionsModel,
    startup,
    chatSettings: {
      value: chatSettings,
      error: chatSettingsError,
      onRetry: retryChatSettingsLoad,
    },
    banners: {
      repoConfigError: core.optionsModel.repoConfig.isError
        ? core.optionsModel.repoConfig.error
        : null,
      onRetryRepoConfig: retryRepoConfig,
      preSaveError: core.hostValidationError ? null : core.preSaveError,
    },
    discard: {
      confirmOpen: discardConfirmOpen,
      setConfirmOpen: setDiscardConfirmOpen,
      onClick: handleDiscardClick,
    },
  };
}
