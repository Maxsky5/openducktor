import type {
  AgentRuntimeCatalog,
  AgentSubagentCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import type { ChatComposerPromptInputRuntime } from "./chat-composer-prompt-input-runtime";
import { useMemo } from "react";
import { useChatComposerCatalogSurface } from "./use-chat-composer-catalog-surface";

const EMPTY_SUBAGENT_CATALOG: AgentSubagentCatalog = { subagents: [] };

type UseChatComposerSubagentsArgs = {
  promptInputRuntime: ChatComposerPromptInputRuntime;
  supportsSubagentReferences: boolean;
  loadRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
};

export const useChatComposerSubagents = ({
  promptInputRuntime,
  supportsSubagentReferences,
  loadRuntimeCatalog,
}: UseChatComposerSubagentsArgs) => {
  const { catalog, error, isLoading, retry } = useChatComposerCatalogSurface({
    promptInputRuntime,
    supports: supportsSubagentReferences,
    loadRuntimeCatalog,
    selectSurface: (runtimeCatalog) => runtimeCatalog?.subagents,
    emptyCatalog: EMPTY_SUBAGENT_CATALOG,
  });

  return useMemo(
    () => ({
      subagentCatalog: catalog,
      subagents: catalog.subagents,
      subagentsError: error,
      isSubagentsLoading: isLoading,
      retrySubagents: retry,
    }),
    [catalog, error, isLoading, retry],
  ) satisfies {
    subagentCatalog: AgentSubagentCatalog;
    subagents: AgentSubagentCatalog["subagents"];
    subagentsError: string | null;
    isSubagentsLoading: boolean;
    retrySubagents: (() => void) | null;
  };
};
