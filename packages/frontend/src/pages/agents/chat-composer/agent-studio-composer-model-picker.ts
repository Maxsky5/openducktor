import type {
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeProfileEntry,
  RuntimeProfileId,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import type { QueryClient } from "@tanstack/react-query";
import { retryRuntimeCatalog } from "@openducktor/frontend-core/queries/runtime-catalog";
import type {
  RuntimeCatalogProfileTarget,
  RuntimeModelCatalogQueryResource,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { ChatComposerPromptInputRuntimeSource } from "@openducktor/frontend-core/sessions/composer/prompt-input/chat-composer-prompt-input-runtime";
import {
  buildLockedSessionModelPickerRuntimes,
  buildModelPickerRuntimesFromCatalogs,
  type ModelPickerRuntime,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";

export const buildAgentStudioModelPickerRuntimes = ({
  availableRuntimeDefinitions,
  hasSessionTarget,
  modelPickerRuntimeDefinitions,
  modelPickerProfiles,
  profiles,
  repoModelPickerResources,
  selectedSessionIdentity,
  selectedSessionProfileId,
  sessionModelCatalog,
  isSessionModelCatalogLoading,
  catalogError,
  workspaceId,
  queryClient,
  loadRuntimeCatalog,
}: {
  availableRuntimeDefinitions: RuntimeDescriptor[];
  hasSessionTarget: boolean;
  modelPickerRuntimeDefinitions: RuntimeDescriptor[];
  modelPickerProfiles: readonly RuntimeCatalogProfileTarget[];
  profiles: readonly RuntimeProfileEntry[];
  repoModelPickerResources: readonly RuntimeModelCatalogQueryResource[];
  selectedSessionIdentity: AgentSessionIdentity | null;
  selectedSessionProfileId: RuntimeProfileId | undefined;
  sessionModelCatalog: AgentModelCatalog | null;
  isSessionModelCatalogLoading: boolean;
  catalogError: string | null;
  workspaceId: string | null;
  queryClient: QueryClient;
  loadRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
}): ModelPickerRuntime[] => {
  const availableKinds = new Set(availableRuntimeDefinitions.map((runtime) => runtime.kind));
  if (!hasSessionTarget) {
    return buildModelPickerRuntimesFromCatalogs({
      runtimeDefinitions: modelPickerRuntimeDefinitions,
      profileTargets: modelPickerProfiles,
      profiles,
      resources: repoModelPickerResources,
      availableKinds,
    });
  }
  return buildLockedSessionModelPickerRuntimes({
    runtimeDefinitions: modelPickerRuntimeDefinitions,
    availableKinds,
    sessionRuntimeKind: selectedSessionIdentity?.runtimeKind,
    sessionRuntimeProfileId: selectedSessionProfileId,
    profiles,
    catalog: sessionModelCatalog,
    isLoading: isSessionModelCatalogLoading,
    error: catalogError,
    unavailableReason: "The current session model catalog is unavailable.",
    retry: async (): Promise<void> => {
      if (!workspaceId || !selectedSessionIdentity) {
        throw new Error(
          "A workspace and session are required to refresh the session model catalog.",
        );
      }
      await retryRuntimeCatalog({
        queryClient,
        runtimeRef: {
          runnerId: selectedSessionIdentity.runnerId,
          workspaceId,
          runtimeKind: selectedSessionIdentity.runtimeKind,
          workingDirectory: selectedSessionIdentity.workingDirectory,
          runtimeProfileId: selectedSessionProfileId,
        },
        loadRuntimeCatalog,
      });
    },
  });
};

export function buildPromptInputRuntimeSource(
  selectedSessionIdentity: AgentSessionIdentity | null,
  selectedSessionProfileId: RuntimeProfileId | undefined,
  selectedTargetRuntimeKind: RuntimeKind | null,
  selectedComposerProfileId: RuntimeProfileId | null,
): ChatComposerPromptInputRuntimeSource {
  if (selectedSessionIdentity) {
    return {
      kind: "session",
      session: selectedSessionIdentity,
      runtimeProfileId:
        selectedSessionProfileId === selectedSessionIdentity.runtimeKind
          ? undefined
          : selectedSessionProfileId,
    };
  }
  return {
    kind: "repo",
    runtimeKind: selectedTargetRuntimeKind,
    runtimeProfileId:
      selectedComposerProfileId === selectedTargetRuntimeKind
        ? undefined
        : selectedComposerProfileId,
  };
}
