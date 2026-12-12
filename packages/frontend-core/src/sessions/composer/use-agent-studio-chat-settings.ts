import type { ChatSettings, ReusablePrompt, SettingsSnapshot } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../lib/errors";
import { useWorkspaceChatSettings } from "../../queries/use-workspace-chat-settings";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";

const DEFAULT_REUSABLE_PROMPTS: ReusablePrompt[] = [];

const readReusablePrompts = (snapshot: SettingsSnapshot): ReusablePrompt[] =>
  snapshot.reusablePrompts;

const createChatSettingsLoadError = (workspaceName: string, cause: unknown): Error => {
  return new Error(
    `Failed to load task session settings for "${workspaceName}": ${errorMessage(cause)}`,
    { cause },
  );
};

export function useAgentStudioChatSettings(args: { workspaceName: string | null }) {
  const { workspaceName } = args;
  const hasWorkspace = workspaceName !== null;
  const { chatSettings, chatSettingsError, retryChatSettingsLoad } = useWorkspaceChatSettings({
    hasWorkspace,
  });

  const { data: reusablePrompts, error: reusablePromptsError } = useQuery({
    ...settingsSnapshotQueryOptions(),
    enabled: hasWorkspace,
    select: readReusablePrompts,
  });

  const settingsError = chatSettingsError ?? reusablePromptsError;
  const chatSettingsLoadError =
    workspaceName !== null && settingsError
      ? createChatSettingsLoadError(workspaceName, settingsError)
      : null;

  return {
    chatSettings,
    reusablePrompts: hasWorkspace
      ? (reusablePrompts ?? DEFAULT_REUSABLE_PROMPTS)
      : DEFAULT_REUSABLE_PROMPTS,
    chatSettingsLoadError,
    retryChatSettingsLoad,
  } satisfies {
    chatSettings: ChatSettings | null;
    reusablePrompts: ReusablePrompt[];
    chatSettingsLoadError: Error | null;
    retryChatSettingsLoad: () => void;
  };
}
