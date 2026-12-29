import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import type { RuntimeDescriptor, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { ChevronDown } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { toast } from "sonner";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import {
  useRepositoryWorkflowFiles,
  WORKFLOW_GONE_TEXT,
} from "@/components/features/settings/repository-sharing/repository-sharing-context";
import {
  SharingControl,
  SharingHint,
} from "@/components/features/settings/repository-sharing/sharing-control";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  filterRuntimeDefinitionsForRole,
  findRuntimeDefinition,
} from "@openducktor/frontend-core/lib/agent-runtime";
import { cn } from "@/lib/utils";
import type { RuntimeModelCatalogQueryResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { WorkspaceModelDefaultsDraft, WorkspaceModelDefaultsView } from "@/types/state-slices";
import { ClearModelButton } from "./clear-model-button";
import {
  buildRepositoryAgentControls,
  toRepositoryModelPickerOptions,
} from "./repository-agent-controls";
import {
  applyPickedModelDraft,
  REPOSITORY_SPEED_RESET_DESCRIPTION,
  REPOSITORY_SPEED_RESET_NOTICE,
} from "./repository-agent-selection";
import { RepositoryDefaultModelBlock } from "./repository-default-model";
import { RepositoryModelPickerField } from "./repository-model-picker-field";
import { RepositoryNamingModelBlock } from "./repository-naming-model";
import {
  ensureDraftAgentDefault,
  type ModelDefaultsPresentation,
  type RepoAgentDefaultField,
  repositoryRoleRows,
  resolveRepoAgentDefaultRuntimeKind,
} from "./model-defaults-model";

export type RepositoryModelDefaultsFieldsProps = {
  /** The runner whose profiles and models the fields show. */
  runnerId: string | null;
  presentation?: ModelDefaultsPresentation;
  selectedRepoConfig: WorkspaceModelDefaultsView;
  availableRuntimeDefinitions: RuntimeDescriptor[];
  catalogResources: RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
  loadingState: {
    isLoadingSettings: boolean;
    isSaving: boolean;
  };
  runtimeDefinitionsError: string | null;
  modelWarnings: string[];
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
  onUpdateSelectedRepoAgentDefault: (
    role: string,
    field: RepoAgentDefaultField,
    value: string,
  ) => void;
  onClearSelectedRepoAgentDefault: (role: string) => void;
  onUpdateSelectedRepoDefaultModel: (field: RepoAgentDefaultField, value: string) => void;
  onClearSelectedRepoDefaultModel: () => void;
  defaultModelPlaceholder?: string | undefined;
  /** Shows the naming model card alongside the workspace default model. */
  showNamingModel?: boolean;
};

export function RepositoryModelDefaultsFields({
  runnerId,
  presentation = "settings",
  selectedRepoConfig,
  availableRuntimeDefinitions,
  catalogResources,
  favoriteState,
  loadingState,
  runtimeDefinitionsError,
  modelWarnings,
  getCatalogForRuntime,
  isCatalogLoadingForRuntime,
  onUpdateSelectedRepoConfig,
  onUpdateSelectedRepoAgentDefault,
  onClearSelectedRepoAgentDefault,
  onUpdateSelectedRepoDefaultModel,
  onClearSelectedRepoDefaultModel,
  defaultModelPlaceholder,
  showNamingModel = false,
}: RepositoryModelDefaultsFieldsProps): ReactElement {
  const roleDefaultsHeadingId = useId();
  const { isSaving } = loadingState;
  const isCreation = presentation === "creation";
  const defaultModel = selectedRepoConfig.defaultModel;
  const hasDefaultModel = Boolean(defaultModel?.providerId && defaultModel?.modelId);
  const workflows = useWorkflowSettings({ workspaceId: selectedRepoConfig.workspaceId });
  const workflowFiles = useRepositoryWorkflowFiles();
  const rolesPending = !workflows.data;
  // Creation shows its fields at once. They stay read-only until the roles give the allowed runtimes.
  const isLoadingSettings = loadingState.isLoadingSettings || rolesPending;
  if (workflows.error || (rolesPending && !isCreation)) {
    return (
      <p role={workflows.error ? "alert" : "status"}>
        {workflows.error?.message ?? "Loading workflow roles..."}
      </p>
    );
  }

  const roles = repositoryRoleRows(
    workflows.data?.roles ?? [],
    workflowFiles,
    selectedRepoConfig.agentDefaults,
  );
  const roleRows = roles.map(({ role, label, definition, workflowGone }) => (
    <RepositoryRoleDefaultRow
      key={role}
      presentation={presentation}
      runnerId={runnerId}
      role={role}
      label={label}
      workflowGone={workflowGone}
      runtimeDefinitions={filterRuntimeDefinitionsForRole(availableRuntimeDefinitions, definition)}
      selectedRepoConfig={selectedRepoConfig}
      catalogResources={catalogResources}
      favoriteState={favoriteState}
      hasDefaultModel={hasDefaultModel}
      isLoadingSettings={isLoadingSettings}
      isSaving={isSaving}
      getCatalogForRuntime={getCatalogForRuntime}
      isCatalogLoadingForRuntime={isCatalogLoadingForRuntime}
      onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
      onUpdateSelectedRepoAgentDefault={onUpdateSelectedRepoAgentDefault}
      onClearSelectedRepoAgentDefault={onClearSelectedRepoAgentDefault}
    />
  ));

  return (
    <div className={cn("@container grid", isCreation ? "gap-6" : "gap-4 p-4")}>
      <div
        className={cn(
          "grid grid-cols-1",
          isCreation ? "gap-6" : "gap-3",
          showNamingModel && "@[40rem]:grid-cols-2",
        )}
      >
        <RepositoryDefaultModelBlock
          presentation={presentation}
          runnerId={runnerId}
          selectedRepoConfig={selectedRepoConfig}
          availableRuntimeDefinitions={availableRuntimeDefinitions}
          catalogResources={catalogResources}
          favoriteState={favoriteState}
          loadingState={{ isLoadingSettings, isSaving }}
          getCatalogForRuntime={getCatalogForRuntime}
          isCatalogLoadingForRuntime={isCatalogLoadingForRuntime}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          onUpdateSelectedRepoDefaultModel={onUpdateSelectedRepoDefaultModel}
          onClearSelectedRepoDefaultModel={onClearSelectedRepoDefaultModel}
          placeholder={defaultModelPlaceholder}
        />

        {showNamingModel ? (
          <RepositoryNamingModelBlock
            presentation={presentation}
            runnerId={runnerId}
            selectedRepoConfig={selectedRepoConfig}
            availableRuntimeDefinitions={availableRuntimeDefinitions}
            catalogResources={catalogResources}
            favoriteState={favoriteState}
            loadingState={{ isLoadingSettings, isSaving }}
            getCatalogForRuntime={getCatalogForRuntime}
            isCatalogLoadingForRuntime={isCatalogLoadingForRuntime}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
        ) : null}
      </div>

      <RepositoryModelDefaultsAlerts
        runtimeDefinitionsError={runtimeDefinitionsError}
        modelWarnings={modelWarnings}
      />

      {isCreation ? (
        <CreationRoleDefaults
          customizedCount={
            roles.filter(({ role }) => selectedRepoConfig.agentDefaults[role]?.modelId).length
          }
          disabled={rolesPending}
        >
          {roleRows}
        </CreationRoleDefaults>
      ) : (
        <section
          aria-labelledby={roleDefaultsHeadingId}
          className="overflow-hidden rounded-xl border border-border bg-card"
        >
          <RepositoryRoleDefaultsHeader headingId={roleDefaultsHeadingId} />
          <div className="grid grid-cols-1 gap-3 p-3.5 @[40rem]:grid-cols-2">{roleRows}</div>
        </section>
      )}
    </div>
  );
}

function RepositoryModelDefaultsAlerts({
  runtimeDefinitionsError,
  modelWarnings,
}: {
  runtimeDefinitionsError: string | null;
  modelWarnings: string[];
}): ReactElement | null {
  if (!runtimeDefinitionsError && modelWarnings.length === 0) return null;
  return (
    <>
      {runtimeDefinitionsError ? (
        <p className="text-xs text-warning-muted">
          Could not load runtimes: {runtimeDefinitionsError}
        </p>
      ) : null}
      {modelWarnings.length > 0 ? (
        <div className="rounded-lg border border-warning-border bg-warning-surface p-3 text-xs text-warning-surface-foreground">
          {modelWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}
    </>
  );
}

function RepositoryRoleDefaultsHeader({ headingId }: { headingId: string }): ReactElement {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border bg-well-30 px-4 py-2.5">
      <div className="min-w-0 space-y-0.5">
        <h3 id={headingId} className="text-sm font-semibold text-foreground">
          Agent defaults by role
        </h3>
        <p className="text-xs text-muted-foreground">
          Override the workspace default for specific roles.
        </p>
      </div>
    </div>
  );
}

const customizedRolesText = (count: number): string => {
  if (count === 0) return "Use another model for specific roles.";
  return count === 1 ? "1 role has its own model." : `${count} roles have their own model.`;
};

/** The role models of a new workspace. They start open only when a role has its own model. */
function CreationRoleDefaults({
  customizedCount,
  disabled,
  children,
}: {
  customizedCount: number;
  disabled: boolean;
  children: ReactNode;
}): ReactElement {
  const [isOpen, setIsOpen] = useState(customizedCount > 0);
  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} disabled={disabled}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 justify-start px-2 text-muted-foreground"
          >
            <ChevronDown data-icon="inline-start" className={isOpen ? "rotate-180" : undefined} />
            Role defaults
          </Button>
        </CollapsibleTrigger>
        <p className="text-xs text-muted-foreground">{customizedRolesText(customizedCount)}</p>
      </div>
      <CollapsibleContent className="grid grid-cols-1 gap-4 pt-3 @[40rem]:grid-cols-2">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

type RepositoryRoleDefaultRowProps = {
  presentation: ModelDefaultsPresentation;
  runnerId: string | null;
  role: string;
  label: string;
  /** The repository workflow of the role is no longer in the checkout. */
  workflowGone: boolean;
  runtimeDefinitions: RuntimeDescriptor[];
  selectedRepoConfig: WorkspaceModelDefaultsDraft;
  catalogResources: RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
  hasDefaultModel: boolean;
  isLoadingSettings: boolean;
  isSaving: boolean;
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
  onUpdateSelectedRepoAgentDefault: (
    role: string,
    field: RepoAgentDefaultField,
    value: string,
  ) => void;
  onClearSelectedRepoAgentDefault: (role: string) => void;
};

function RepositoryRoleDefaultRow({
  presentation,
  runnerId,
  role,
  label,
  workflowGone,
  runtimeDefinitions,
  selectedRepoConfig,
  catalogResources,
  favoriteState,
  hasDefaultModel,
  isLoadingSettings,
  isSaving,
  getCatalogForRuntime,
  isCatalogLoadingForRuntime,
  onUpdateSelectedRepoConfig,
  onUpdateSelectedRepoAgentDefault,
  onClearSelectedRepoAgentDefault,
}: RepositoryRoleDefaultRowProps): ReactElement {
  const roleViewModel = buildRepositoryAgentRoleViewModel({
    selectedRepoConfig,
    runtimeDefinitions,
    role,
    getCatalogForRuntime,
    isCatalogLoadingForRuntime,
  });
  const { value } = roleViewModel;
  const controls = buildRepositoryAgentControls({
    ...roleViewModel,
    isSaving,
    includeSpeed: true,
    onSelectSpeed: (speed) => onUpdateSelectedRepoAgentDefault(role, "speed", speed),
  });
  const hasRoleOverride = controls.selectedPickerValue !== null;
  const sharedTarget = { name: "agentDefaults", entry: role } as const;
  const rolePlaceholder = hasDefaultModel ? "Use workspace default" : "Select a model";

  return (
    <div
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col gap-2",
        presentation === "settings" && "rounded-lg border border-border/80 bg-well-20 p-3",
      )}
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{label}</p>
          {workflowGone ? <p className="text-xs text-warning-muted">{WORKFLOW_GONE_TEXT}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <SharingControl target={sharedTarget} label={label} />
          <ClearModelButton
            presentation={presentation}
            hasSelection={hasRoleOverride}
            disabled={isLoadingSettings || isSaving}
            onClick={() => onClearSelectedRepoAgentDefault(role)}
          />
        </div>
      </div>

      <RepositoryModelPickerField
        runnerId={runnerId}
        runtimeDefinitions={runtimeDefinitions}
        catalogResources={catalogResources}
        value={controls.selectedPickerValue}
        favoriteState={favoriteState}
        options={toRepositoryModelPickerOptions({
          controls,
          value,
          optionScope: "full",
          onUpdateField: (field, nextValue) =>
            onUpdateSelectedRepoAgentDefault(role, field, nextValue),
        })}
        isReadOnly={isSaving || isLoadingSettings}
        placeholder={rolePlaceholder}
        onSelect={(selectedValue, targetCatalog) =>
          applyPickedModelDraft({
            currentConfig: selectedRepoConfig,
            readCurrent: (config) => config.agentDefaults[role],
            resolveRuntimeKind: (config) =>
              resolveRepoAgentDefaultRuntimeKind({
                selectedRepoConfig: config,
                runtimeDefinitions,
                role,
              }),
            getCatalogForRuntime,
            targetCatalog,
            value: selectedValue,
            applyNext: (config, next) => ({
              ...config,
              agentDefaults: { ...config.agentDefaults, [role]: next },
            }),
            updateConfig: onUpdateSelectedRepoConfig,
            onSpeedReset: () =>
              toast.info(REPOSITORY_SPEED_RESET_NOTICE, {
                description: REPOSITORY_SPEED_RESET_DESCRIPTION,
              }),
          })
        }
      />
      <SharingHint target={sharedTarget} />
    </div>
  );
}

type RepositoryAgentRoleViewModel = {
  runtimeKind: RuntimeKind | null;
  value: ReturnType<typeof ensureDraftAgentDefault>;
  runtimeDescriptor: RuntimeDescriptor | null;
  catalog: AgentModelCatalog | null;
  isCatalogLoading: boolean;
};

const buildRepositoryAgentRoleViewModel = ({
  selectedRepoConfig,
  runtimeDefinitions,
  role,
  getCatalogForRuntime,
  isCatalogLoadingForRuntime,
}: {
  selectedRepoConfig: WorkspaceModelDefaultsDraft;
  runtimeDefinitions: RuntimeDescriptor[];
  role: string;
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
}): RepositoryAgentRoleViewModel => {
  const value = ensureDraftAgentDefault(selectedRepoConfig.agentDefaults[role] ?? null);
  const runtimeKind = resolveRepoAgentDefaultRuntimeKind({
    selectedRepoConfig,
    runtimeDefinitions,
    role,
  });
  const runtimeDescriptor = runtimeKind
    ? findRuntimeDefinition(runtimeDefinitions, runtimeKind)
    : null;
  const catalog = runtimeKind ? getCatalogForRuntime(runtimeKind, value.runtimeProfileId) : null;

  return {
    runtimeKind,
    value,
    runtimeDescriptor,
    catalog,
    isCatalogLoading: runtimeKind
      ? isCatalogLoadingForRuntime(runtimeKind, value.runtimeProfileId)
      : false,
  };
};
