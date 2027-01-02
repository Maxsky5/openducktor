import {
  type AgentMessageSubmitMode,
  type AgentSessionModelSelection,
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type WorkspaceSession,
} from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import { useWorkspaceChatSettings } from "@openducktor/frontend-core/queries/use-workspace-chat-settings";
import { applyLaunchedWorkspaceSession } from "@openducktor/frontend-core/queries/workspace-sessions";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { WorkspaceAccessRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useNewSessionDraftLaunch } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { repoRootRoleDraftChoices } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-draft-validation";
import { useCallback, useMemo } from "react";
import { useCreateModelPickerProps } from "@/pages/workspace-sessions/use-workspace-session-model-picker";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useNewDraftComposerModel } from "@/pages/workspace-sessions/workspace-session-chat-composer";
import { useEditorChat, useEditorChatStore, workspaceChatOf } from "./editor-chat-store";

const DESIGNER_DRAFT_CHOICES = repoRootRoleDraftChoices(BUILTIN_WORKFLOW_DESIGNER_ROLE_ID);

/**
 * The new Workflow designer chat of a workspace. The user chooses the runtime and the model, seeded
 * from the default model of the workspace, and writes the first message. The first send starts the
 * session at the repository root, or in its own folder in No project, and the panel then shows that
 * session.
 */
export function useDesignerNewChat({
  checkout,
  decorateParts,
}: {
  /** The workspace on the runner that starts the session. */
  checkout: WorkspaceAccessRef;
  decorateParts: (parts: AgentUserMessagePart[]) => AgentUserMessagePart[];
}) {
  const { workspaceId } = checkout;
  const connection = useClientConnection();
  const store = useEditorChatStore();
  const { newChat } = useEditorChat((state) => workspaceChatOf(state, workspaceId));
  const { chatSettings, chatSettingsError, retryChatSettingsLoad } = useWorkspaceChatSettings({
    hasWorkspace: true,
  });

  const handleSelectModel = useCallback(
    (selection: AgentSessionModelSelection | null) => {
      store.getState().setNewChatModel(workspaceId, selection);
    },
    [store, workspaceId],
  );
  const launchDraftId = useCallback(
    () => store.getState().newChatDraftId(workspaceId),
    [store, workspaceId],
  );
  const launch = useNewSessionDraftLaunch({
    target: checkout,
    workspaceId,
    draftId: newChat.draftId,
    launchDraftId,
    composer: newChat.composer,
    choices: DESIGNER_DRAFT_CHOICES,
    selectedModel: newChat.selectedModel,
    onSelectModel: handleSelectModel,
    decorateParts,
  });
  const { repoConfig, startup, submit } = launch;
  const picker = useCreateModelPickerProps(launch.model);

  const onSend = useCallback(
    async (submittedComposer: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => {
      const outcome = await submit({
        submittedComposer,
        onSavedRecord: (record: WorkspaceSession) => {
          applyLaunchedWorkspaceSession(connection.queryClient, workspaceId, record);
          store.getState().openStartedSession(workspaceId, record.id);
        },
      });
      return outcome !== null && !outcome.error;
    },
    [connection, store, submit, workspaceId],
  );

  const composerPersistence = useMemo(
    () => store.getState().newChatComposer(workspaceId, newChat.generation),
    [store, workspaceId, newChat.generation],
  );
  const nextPersistence = useWorkspaceSessionChatDraftPersistence(
    workspaceId,
    newChat.draftId ?? "new-chat",
  );
  const hasPullRequests = hasRepository(checkout);
  const pullRequestSource = useMemo(
    () =>
      hasPullRequests ? { workspace: { workspaceId, targetRunnerId: checkout.runnerId } } : null,
    [hasPullRequests, workspaceId, checkout.runnerId],
  );
  const sessionMentionScope = useSessionMentionScope(
    workspaceId,
    null,
    undefined,
    checkout.runnerId,
  );
  const composerModel = useNewDraftComposerModel({
    displayedSessionKey: `workflow-designer-new-chat:${workspaceId}:${newChat.generation}`,
    pullRequestSource,
    startup,
    validation: launch.validation,
    draftPersistence: composerPersistence,
    nextPersistence,
    onSend,
    picker,
    promptInput: launch.promptInput,
    sessionMentionScope,
  });

  return {
    composerModel,
    draftId: newChat.draftId,
    showingTranscript: startup.showingTranscript,
    submittedComposer: startup.submittedComposer,
    chatSettings: { value: chatSettings, error: chatSettingsError, onRetry: retryChatSettingsLoad },
    repoConfigError: repoConfig.isError ? repoConfig.error : null,
    retryRepoConfig: () => void repoConfig.refetch(),
    preSaveError: launch.preSaveError,
  };
}
