import { promoteTypedGoalCommand } from "@openducktor/frontend-core/sessions/goals/goal-send-rules";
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
import { useRequiredWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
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
  onSavedRecord,
}: Pick<
  WorkspaceSessionDraftViewProps,
  "workspace" | "draft" | "supportsTools" | "onSavedRecord"
>) {
  // The sessions page shows a draft only for a workspace with a checkout.
  const checkout = useRequiredWorkspaceCheckout(workspace);
  const core = useWorkspaceSessionDraftCore({ checkout, draft, reserveSessionId: supportsTools });
  const { startupAttempts } = useClientConnection();
  const { chatSettings, chatSettingsError, retryChatSettingsLoad } = useWorkspaceChatSettings({
    hasWorkspace: true,
  });
  const picker = useCreateModelPickerProps(core.model);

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
    workingDirectory: sessionDraftStartFolder(draft, checkout.repoPath),
    onSend: sendMessage,
    visibility: documentVisibility,
  });
  const { onSend: sendWithPendingItems } = pendingSend;
  const handleSend = useCallback(
    async (text: AgentChatComposerDraft, mode: AgentMessageSubmitMode): Promise<boolean> => {
      // The launch runs a typed `/goal` as the command, so the pending items see the command too.
      return (await sendWithPendingItems(promoteTypedGoalCommand(text), mode)) === true;
    },
    [sendWithPendingItems],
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
    pendingSend,
  });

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
  };
}
