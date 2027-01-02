import type { WorkspaceAccessRef } from "../../../workspaces/workspace-runner";
import type { ReusablePrompt, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useRuntimeAvailabilityContext } from "../../../app-state/app-state-contexts";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";
import {
  type ChatComposerPromptInputRuntimeSource,
  resolveChatComposerPromptInputRuntime,
} from "./chat-composer-prompt-input-runtime";
import { SESSION_FOLDER_MENTIONS_REASON } from "../../../workspace-sessions/session-work-folder";
import { createChatComposerFileSearch } from "./create-chat-composer-file-search";
import { resolveRuntimePromptInputSupport } from "./runtime-prompt-input-support";
import { useChatComposerCatalogRefresh } from "./use-chat-composer-catalog-refresh";
import { useChatComposerSkills } from "./use-chat-composer-skills";
import { useChatComposerSlashCommands } from "./use-chat-composer-slash-commands";
import { useChatComposerSubagents } from "./use-chat-composer-subagents";
import type { SideChatScope } from "../../side-chats";
import { useRuntimeGoalAvailability } from "../../goals/use-runtime-goal-availability";

/**
 * The prompt input catalogs of one chat: slash commands, skills, subagents, and file search. They
 * come from the runtime of the session, in the directory where the session works.
 */
export function useSessionPromptInput({
  checkout,
  enabled = true,
  runtimeKind,
  runtimeProfileId,
  workingDirectory,
  identity,
  runtimeReadinessState,
  reusablePrompts,
  offersGoal = true,
  sideChats,
}: {
  /** The workspace on its runner, a stable object. Null without a workspace. */
  checkout: WorkspaceAccessRef | null;
  enabled?: boolean;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  /** The folder of the session, or null for a No project draft, which has no folder yet. */
  workingDirectory: string | null;
  /** The runtime session, or null before the chat has one. */
  identity: AgentSessionIdentity | null;
  runtimeReadinessState: Parameters<
    typeof resolveChatComposerPromptInputRuntime
  >[0]["runtimeReadinessState"];
  reusablePrompts: ReusablePrompt[];
  /**
   * False for a chat whose first message cannot set a goal. The menu then leaves out the `/goal` of
   * OpenDucktor. A `goal` command of the runtime itself stays.
   */
  offersGoal?: boolean;
  /** The side chats of the chat, for a caller above their provider. */
  sideChats?: SideChatScope | undefined;
}) {
  const runtime = useRuntimeAvailabilityContext(identity?.runnerId ?? checkout?.runnerId);
  const queryClient = useQueryClient();
  const promptInputRuntime = useMemo(() => {
    const source: ChatComposerPromptInputRuntimeSource = identity
      ? { kind: "session", session: identity, runtimeProfileId }
      : { kind: "repo", runtimeKind, runtimeProfileId };
    const resolved = resolveChatComposerPromptInputRuntime({
      checkout,
      enabled,
      runtimeReadinessState,
      source,
    });
    if (resolved.state !== "available") return resolved;
    return {
      ...resolved,
      runtimeRef: {
        ...resolved.runtimeRef,
        workingDirectory: workingDirectory ?? undefined,
      },
    };
  }, [
    identity,
    runtimeProfileId,
    runtimeReadinessState,
    checkout,
    runtimeKind,
    workingDirectory,
    enabled,
  ]);
  const hasFolder = workingDirectory !== null;
  const support = useMemo(() => {
    const resolved = resolveRuntimePromptInputSupport({
      runtimeDefinitions: runtime.allRuntimeDefinitions,
      runtimeKind,
    });
    return hasFolder ? resolved : { ...resolved, supportsFileSearch: false };
  }, [hasFolder, runtime.allRuntimeDefinitions, runtimeKind]);
  const goals = useRuntimeGoalAvailability(
    runtimeKind,
    runtimeProfileId,
    identity?.runnerId ?? checkout?.runnerId,
  );
  const slashCommands = useChatComposerSlashCommands({
    sideChats,
    promptInputRuntime,
    runtimeSupportsSlashCommands: support.runtimeSupportsSlashCommands,
    reusablePrompts,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
    goalsAvailable: offersGoal && goals?.available === true,
  });
  const skills = useChatComposerSkills({
    promptInputRuntime,
    supportsSkillReferences: support.supportsSkillReferences,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
  });
  const subagents = useChatComposerSubagents({
    promptInputRuntime,
    supportsSubagentReferences: support.supportsSubagentReferences,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
  });
  const searchFiles = useMemo(
    () =>
      createChatComposerFileSearch({
        promptInputRuntime,
        supportsFileSearch: support.supportsFileSearch,
        queryClient,
        loadFileSearchForRepo: runtime.loadRepoRuntimeFileSearch,
      }),
    [
      promptInputRuntime,
      queryClient,
      runtime.loadRepoRuntimeFileSearch,
      support.supportsFileSearch,
    ],
  );
  const refreshCatalogIfStale = useChatComposerCatalogRefresh({
    promptInputRuntime,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
  });

  // A chat composer reads these values, so they keep their identity while they hold.
  return useMemo(
    () => ({
      support,
      /** Why the draft has no file mentions yet, or null. */
      fileMentionsUnavailableReason: hasFolder ? null : SESSION_FOLDER_MENTIONS_REASON,
      goals,
      slashCommands,
      skills,
      subagents,
      searchFiles,
      refreshCatalogIfStale,
    }),
    [
      goals,
      hasFolder,
      refreshCatalogIfStale,
      searchFiles,
      skills,
      slashCommands,
      subagents,
      support,
    ],
  );
}

export type SessionPromptInput = ReturnType<typeof useSessionPromptInput>;
