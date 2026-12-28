import type { ReactElement } from "react";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import { selectPickedModel } from "./repository-agent-selection";
import { RepositoryModelBlock, type RepositoryModelBlockProps } from "./repository-model-block";

const NAMING_MODEL = { name: "namingModel" } as const;

type RepositoryNamingModelBlockProps = Pick<
  RepositoryModelBlockProps,
  | "presentation"
  | "runnerId"
  | "catalogResources"
  | "favoriteState"
  | "loadingState"
  | "getCatalogForRuntime"
  | "isCatalogLoadingForRuntime"
> & {
  selectedRepoConfig: WorkspaceModelDefaultsDraft;
  availableRuntimeDefinitions: RepositoryModelBlockProps["runtimeDefinitions"];
  onUpdateSelectedRepoConfig: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
};

/** The model that writes short session titles and branch names. It has no agent profile. */
export function RepositoryNamingModelBlock({
  selectedRepoConfig,
  availableRuntimeDefinitions,
  onUpdateSelectedRepoConfig,
  ...block
}: RepositoryNamingModelBlockProps): ReactElement {
  return (
    <RepositoryModelBlock
      {...block}
      title="Naming model"
      description={
        block.presentation === "creation"
          ? "Optional. Names chats and branches for you."
          : "Names chats, side chats and branches. Without a model, chats and side chats use the first message as the title. Task branches use the task title, and new chat worktrees need a name."
      }
      optionScope="effort_only"
      value={selectedRepoConfig.namingModel ?? null}
      runtimeDefinitions={availableRuntimeDefinitions}
      onSelectModel={(value, targetCatalog) =>
        onUpdateSelectedRepoConfig((repoConfig) => {
          const next = selectPickedModel(repoConfig.namingModel, value, targetCatalog, {
            includeSpeed: false,
          });
          if (!next) return repoConfig;
          const nextNaming: NonNullable<WorkspaceModelDefaultsDraft["namingModel"]> = {
            runtimeKind: next.runtimeKind,
            providerId: next.providerId,
            modelId: next.modelId,
            variant: next.variant,
          };
          if (next.runtimeProfileId) {
            nextNaming.runtimeProfileId = next.runtimeProfileId;
          }
          return { ...repoConfig, namingModel: nextNaming };
        })
      }
      onUpdateField={(field, value) =>
        onUpdateSelectedRepoConfig((repoConfig) =>
          field === "variant" && repoConfig.namingModel
            ? { ...repoConfig, namingModel: { ...repoConfig.namingModel, variant: value } }
            : repoConfig,
        )
      }
      onClear={() =>
        onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, namingModel: undefined }))
      }
      sharedTarget={NAMING_MODEL}
    />
  );
}
