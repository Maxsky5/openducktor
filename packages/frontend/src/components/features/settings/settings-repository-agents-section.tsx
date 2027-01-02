import {
  type ModelDefaultSlot,
  type ModelDefaultsLevel,
  resolveRuntimeProfileId,
  type RuntimeDescriptor,
  type SettingsRepoConfig,
  type SharedSettingTarget,
} from "@openducktor/contracts";
import {
  type ModelDefaults,
  modelSettingsLevels,
  ownModel,
  resolveModelSlot,
} from "@openducktor/core";
import { useAreRuntimesPending } from "@openducktor/frontend-core/app-state/app-state-contexts";
import type {
  ModelDefaultDraft,
  RepoAgentDefaultDraft,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import {
  modelProblemOnRunner,
  modelSlotKey,
  modelSlotLabel,
  modelSlots,
} from "@openducktor/frontend-core/models/model-defaults";
import {
  modelDefaultProblem,
  NAMING_MODEL_DETAIL,
  NAMING_MODEL_SESSIONS_DETAIL,
} from "@openducktor/frontend-core/models/model-page-text";
import { runtimeDefinitionsForSlot } from "@openducktor/frontend-core/models/use-default-model-pickers";
import { useReportedProfiles } from "@openducktor/frontend-core/models/use-reported-profiles";
import type { ModelSlotSources } from "@openducktor/frontend-core/models/use-model-slot";
import { useModelSettings } from "@openducktor/frontend-core/models/use-model-settings";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { useShownDefaults } from "@openducktor/frontend-core/models/use-shown-defaults";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { type ReactElement, useMemo } from "react";
import {
  FoldedRolesRow,
  ModelDefaultRow,
  ModelDefaultsTable,
} from "@/components/features/repository/model-defaults/model-defaults-table";
import { repositoryRoleRows } from "@/components/features/repository/model-defaults/model-defaults-model";
import { ModelSlotField } from "@/components/features/repository/model-defaults/model-slot-field";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RefreshCw } from "lucide-react";
import {
  useRepositoryWorkflowFiles,
  useSharedSettings,
  WORKFLOW_GONE_TEXT,
} from "./repository-sharing/repository-sharing-context";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { WorkflowSettingsStatus } from "./workflow-settings-status";

const DEFAULT_MODEL: SharedSettingTarget = { name: "defaultModel" };
const NAMING_MODEL: SharedSettingTarget = { name: "namingModel" };

type RepositoryAgentsSectionProps = {
  sources: ModelSlotSources;
  repository: SettingsRepoConfig;
  runtimeDefinitions: RuntimeDescriptor[];
  disabled: boolean;
  runtimeDefinitionsError: string | null;
  onUpdateModel: (slot: ModelDefaultSlot, model: ModelDefaultDraft | null) => void;
};

type Level = ModelDefaults & Partial<Pick<ModelDefaultsLevel, "runnerId">>;

type SlotRow = {
  key: string;
  slot: ModelDefaultSlot;
  target: SharedSettingTarget;
  label: string;
  detail?: string | undefined;
  own: RepoAgentDefaultDraft | null;
  /** No level sets the model of the role, so it uses the default model. */
  isInherited: boolean;
  /** The model that applies, and its level. */
  resolved: ReturnType<typeof resolveModelSlot<Level>>;
  runtimeDefinitions: RuntimeDescriptor[];
};

const sharingTargetOf = (slot: ModelDefaultSlot): SharedSettingTarget => {
  if (slot.kind === "default") return DEFAULT_MODEL;
  if (slot.kind === "naming") return NAMING_MODEL;
  return { name: "agentDefaults", entry: slot.roleId };
};

/** The repository models. Each row shows the model in use and the level that gives it. */
export function RepositoryAgentsSection({
  sources,
  repository,
  runtimeDefinitions,
  disabled,
  runtimeDefinitionsError,
  onUpdateModel,
}: RepositoryAgentsSectionProps): ReactElement {
  const { runnerId, catalogResources } = sources;
  // No project has no task board, so it has no roles of task sessions.
  const withTasks = hasTaskBoard(repository);
  const workflows = useWorkflowSettings({ workspaceId: repository.workspaceId });
  const workflowFiles = useRepositoryWorkflowFiles();
  const sharedSetting = useSharedSettings();
  const { isSupported, settings, readError, retryRead } = useModelSettings();
  /** The levels below the repository are unknown until the host answers. */
  const isUnknown = isSupported && settings === null;
  const runners = useRunners().data?.runners;
  const reportedProfiles = useReportedProfiles();
  const isPending = useAreRuntimesPending(runnerId);
  const isReported = reportedProfiles(runners?.find((row) => row.runnerId === runnerId)) !== null;
  const levels = useMemo<readonly Level[]>(
    () => [repository, ...(settings ? modelSettingsLevels(settings, runnerId) : [])],
    [repository, runnerId, settings],
  );
  const roles = (withTasks && workflows.data?.roles) || [];
  const roleRows = repositoryRoleRows(roles, workflowFiles, repository.agentDefaults);
  const detailOf = (slot: ModelDefaultSlot): string | undefined => {
    if (slot.kind === "naming")
      return withTasks ? NAMING_MODEL_DETAIL : NAMING_MODEL_SESSIONS_DETAIL;
    const isGone =
      slot.kind === "role" &&
      roleRows.some(({ role, workflowGone }) => role === slot.roleId && workflowGone);
    return isGone ? WORKFLOW_GONE_TEXT : undefined;
  };
  const rows = modelSlots(roleRows).map((slot): SlotRow => {
    const target = sharingTargetOf(slot);
    const resolved = resolveModelSlot(levels, slot);
    const sharing = sharedSetting(target)?.status ?? "local";
    return {
      key: modelSlotKey(slot),
      slot,
      target,
      label: modelSlotLabel(slot, roleRows),
      detail: detailOf(slot),
      own: ownModel(repository, slot),
      // A file that sets the role but does not apply keeps the row, because the row tells why.
      isInherited: sharing === "local" && !(resolved && ownModel(resolved.level, slot)),
      resolved,
      runtimeDefinitions: runtimeDefinitionsForSlot(runtimeDefinitions, roles, slot),
    };
  });
  const scope = `${repository.workspaceId}:${runnerId}`;
  const { shown, folded, isExpanded, setExpanded } = useShownDefaults(rows, scope);
  if (!workflows.data) return <WorkflowSettingsStatus error={workflows.error} />;

  const sourceOf = ({ slot, target, own, isInherited, resolved }: SlotRow): string => {
    if (!resolved && isUnknown) return readError ? "Unknown" : "";
    if (slot.kind === "role" && isInherited) return "Default model";
    if (!resolved) return "Not set";
    const { runnerId: owner } = resolved.level;
    if (owner === undefined)
      return own && sharedSetting(target)?.status === "shared"
        ? "Shared file"
        : withTasks
          ? "Repository"
          : "Workspace";
    if (owner === null) return "All runners";
    return runners?.find((runner) => runner.runnerId === owner)?.displayName ?? "Runner";
  };
  const isLoadingModel = ({ resolved }: SlotRow): boolean => {
    if (!resolved) return false;
    const { runtimeKind, runtimeProfileId } = resolved.model;
    const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
    const resource = catalogResources.find((entry) => entry.runtimeProfileId === profileId);
    return resource ? resource.isLoading && !resource.catalog : isPending;
  };
  const problemOf = ({ slot, resolved }: SlotRow): string | null => {
    // A role that follows a default model has no own problem. The default model shows it.
    if (!resolved || !ownModel(resolved.level, slot) || runnerId === null || !isReported)
      return null;
    const catalogs = catalogResources.map((resource) => ({ ...resource, runnerId }));
    const problem = modelProblemOnRunner(catalogs, runnerId, resolved.model);
    return problem === "off"
      ? "This model is off in Settings > Models."
      : modelDefaultProblem({ problem });
  };

  const renderRow = (row: SlotRow) => (
    <ModelDefaultRow
      key={row.key}
      label={row.label}
      detail={row.detail}
      source={sourceOf(row)}
      problem={problemOf(row)}
      clearLabel="Clear"
      onClear={row.own ? () => onUpdateModel(row.slot, null) : null}
      disabled={disabled}
      actions={
        // A role that uses the default model has nothing of its own to save.
        row.slot.kind === "role" && row.isInherited ? null : (
          <SharingControl target={row.target} label={row.label} inherited={row.resolved?.model} />
        )
      }
      hint={<SharingHint target={row.target} inUse={row.resolved?.model} />}
    >
      <ModelSlotField
        isLoading={isLoadingModel(row)}
        sources={sources}
        runtimeDefinitions={row.runtimeDefinitions}
        slot={row.slot}
        value={row.own}
        effective={row.resolved?.model ?? null}
        emptyText={isUnknown ? "Select a model" : undefined}
        readOnly={disabled}
        onChange={(model) => onUpdateModel(row.slot, model)}
      />
    </ModelDefaultRow>
  );

  return (
    <div className="grid gap-4 p-4">
      {runtimeDefinitionsError ? (
        <p className="text-xs text-warning-muted">
          Could not load runtimes: {runtimeDefinitionsError}
        </p>
      ) : null}
      {isUnknown && readError ? (
        <Alert variant="destructive" className="wrap-anywhere">
          Could not read the models that this {withTasks ? "repository" : "workspace"} inherits.{" "}
          {readError}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 justify-self-start"
            onClick={retryRead}
          >
            <RefreshCw /> Retry
          </Button>
        </Alert>
      ) : null}
      <ModelDefaultsTable title="Default models" listKey={scope}>
        {[
          ...shown.map(renderRow),
          ...(folded.length
            ? [
                <FoldedRolesRow
                  key="roles"
                  isPartial={shown.some((row) => row.slot.kind === "role")}
                  isExpanded={isExpanded}
                  onToggle={() => setExpanded(!isExpanded)}
                />,
              ]
            : []),
          ...(isExpanded ? folded.map(renderRow) : []),
        ]}
      </ModelDefaultsTable>
    </div>
  );
}
