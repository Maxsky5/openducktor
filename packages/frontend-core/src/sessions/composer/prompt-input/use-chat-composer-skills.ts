import type { AgentRuntimeCatalog, AgentSkillCatalog } from "@openducktor/core";
import type { ChatComposerPromptInputRuntime } from "./chat-composer-prompt-input-runtime";
import { useMemo } from "react";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import { useChatComposerCatalogSurface } from "./use-chat-composer-catalog-surface";

const EMPTY_SKILL_CATALOG: AgentSkillCatalog = { skills: [] };

type UseChatComposerSkillsArgs = {
  promptInputRuntime: ChatComposerPromptInputRuntime;
  supportsSkillReferences: boolean;
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
};

export const useChatComposerSkills = ({
  promptInputRuntime,
  supportsSkillReferences,
  loadRuntimeCatalog,
}: UseChatComposerSkillsArgs) => {
  const { catalog, error, isLoading, isMcpPromptsLoading, retry } = useChatComposerCatalogSurface({
    promptInputRuntime,
    supports: supportsSkillReferences,
    loadRuntimeCatalog,
    selectSurface: (runtimeCatalog) => runtimeCatalog?.skills,
    emptyCatalog: EMPTY_SKILL_CATALOG,
  });

  return useMemo(
    () => ({
      skills: catalog.skills,
      skillsError: error,
      isSkillsLoading: isLoading || isMcpPromptsLoading,
      retrySkills: retry,
    }),
    [catalog.skills, error, isLoading, isMcpPromptsLoading, retry],
  ) satisfies {
    skills: AgentSkillCatalog["skills"];
    skillsError: string | null;
    isSkillsLoading: boolean;
    retrySkills: (() => void) | null;
  };
};
