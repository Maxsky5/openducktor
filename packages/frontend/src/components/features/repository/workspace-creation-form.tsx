import { DEFAULT_BRANCH_AUTO_UPDATE } from "@openducktor/contracts";
import { useBranchAutoUpdateSupport } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { ArrowLeft, ArrowRight, ChevronDown, FolderGit2, RefreshCw } from "lucide-react";
import { type ReactElement, useState } from "react";
import {
  applyRepoAgentDefaultField,
  ensureDraftAgentDefault,
} from "@/components/features/repository/model-defaults/model-defaults-model";
import { RepositoryModelDefaultsFields } from "@/components/features/repository/model-defaults/repository-model-defaults-fields";
import { LoadingStatus } from "./load-status";
import { RunnerPicker, RunnerStatus } from "@/components/features/runners/runner-picker";
import { SettingsRunnersSection } from "@/components/features/settings/settings-runners-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PathText } from "@/components/ui/path-text";
import { Stepper, type StepperStep } from "@/components/ui/stepper";
import { Switch } from "@/components/ui/switch";
import { type RepositoryLayout, RepositorySource } from "./repository-source";
import { Spinner } from "@/components/ui/spinner";
import { BranchAutoUpdateCard } from "./branch-auto-update-card";
import { DefaultTargetBranchField } from "./default-target-branch-field";
import { FooterAction } from "./footer-action";
import type { WorkspaceCreationController, WorkspaceCreationStage } from "./use-workspace-creation";
import type { WorkspaceCreationModelSurface } from "./use-workspace-creation-models";
import { getModelWarnings } from "./workspace-model-warnings";
import { WorkspaceProviderFields } from "./workspace-provider-fields";

const STAGES: readonly StepperStep<WorkspaceCreationStage>[] = [
  {
    id: "repository",
    title: "Repository",
    shortTitle: "Repo",
    description: "Open a folder or clone",
  },
  {
    id: "details",
    title: "Workspace details",
    shortTitle: "Details",
    description: "Name, branch and Git provider",
  },
  { id: "models", title: "Models", description: "Set your defaults" },
];

type ControllerProps = { controller: WorkspaceCreationController };

export function WorkspaceCreationStepper({ stage }: { stage: WorkspaceCreationStage }) {
  return (
    <div className="-mx-1 min-w-0">
      <Stepper steps={STAGES} step={stage} label="Workspace setup stages" fill />
    </div>
  );
}

type WorkspaceCreationStepProps = ControllerProps & {
  models: WorkspaceCreationModelSurface;
  children: RepositoryLayout;
};

export function WorkspaceCreationStep({
  controller,
  models,
  children,
}: WorkspaceCreationStepProps): ReactElement {
  const { runner, stage } = controller;
  if (stage === "repository") {
    const machine =
      runner.showRunner && runner.runner ? (
        <RunnerPicker
          choice={runner}
          onSelect={(id) => void controller.chooseRunner(id)}
          disabled={controller.busy}
          showReason={false}
        />
      ) : null;
    if (!runner.runner)
      return children({
        fields: (
          <>
            {machine}
            <MissingRunner controller={controller} />
          </>
        ),
        action: null,
      });
    return (
      <RepositorySource
        key={runner.runnerId}
        runner={runner.runner}
        runnerField={machine}
        unavailable={runner.reason}
        source={controller.source}
        onSourceChange={controller.chooseSource}
        initialPath={controller.repoPath || undefined}
        onFolder={controller.confirmRepo}
        onClone={controller.clone}
        busy={controller.busy}
        cloning={controller.cloning}
        confirmLabel="Use this folder"
      >
        {({ fields, action, cancel }) =>
          children({
            fields: (
              <>
                {fields}
                {controller.provider.error ? (
                  <Alert variant="destructive" className="wrap-anywhere">
                    {controller.provider.error} Retry the action.
                  </Alert>
                ) : null}
              </>
            ),
            action,
            cancel,
          })
        }
      </RepositorySource>
    );
  }
  return children({
    fields: (
      <>
        {machineBlocked(controller) ? (
          <Alert variant="warning" className="wrap-anywhere">
            {runner.reason}
          </Alert>
        ) : null}
        {stage === "details" ? (
          <WorkspaceDetailsFields controller={controller} />
        ) : (
          <fieldset disabled={controller.fieldsLocked} className="grid min-w-0 gap-4">
            <WorkspaceModelsFields controller={controller} surface={models} />
            <CreationError controller={controller} />
          </fieldset>
        )}
      </>
    ),
    action:
      stage === "details" ? (
        <ContinueAction controller={controller} />
      ) : (
        <CreateAction controller={controller} />
      ),
  });
}

/** After the commit, the last steps run on the server and need no runner. */
const machineBlocked = ({ runner, committed }: WorkspaceCreationController) =>
  !runner.ready && !committed;

function MissingRunner({ controller }: ControllerProps): ReactElement {
  const { list, reason, isPending } = controller.runner;
  if (list?.runners.length === 0) return <SettingsRunnersSection />;
  if (isPending) return <LoadingStatus>Loading runners…</LoadingStatus>;
  return <Alert variant="warning">{reason}</Alert>;
}

export function WorkspaceCreationBackAction({ controller }: ControllerProps): ReactElement | null {
  if (controller.stage === "repository") return null;
  return (
    <FooterAction
      icon={ArrowLeft}
      label="Back"
      disabled={!controller.canGoBack}
      onClick={controller.back}
    />
  );
}

function ContinueAction({ controller }: ControllerProps): ReactElement {
  return (
    <Button
      type="button"
      className="min-w-0 max-w-full"
      disabled={!controller.canContinue || machineBlocked(controller)}
      aria-busy={controller.continuing}
      onClick={() => void controller.next()}
    >
      <span className="truncate">Continue</span>
      {controller.continuing ? (
        <Spinner className="size-4" />
      ) : (
        <ArrowRight data-icon="inline-end" />
      )}
    </Button>
  );
}

function CreateAction({ controller }: ControllerProps): ReactElement {
  const isSubmitting = controller.progress !== "idle";
  let label = "Create workspace";
  if (controller.progress === "creating") label = "Creating workspace...";
  else if (controller.progress === "finishing") label = "Opening workspace...";
  return (
    <Button
      type="button"
      className="min-w-0 max-w-full"
      disabled={
        controller.busy || controller.validationError !== null || machineBlocked(controller)
      }
      aria-busy={isSubmitting}
      onClick={() => void controller.submit()}
    >
      {isSubmitting ? (
        <Spinner className="size-4" />
      ) : (
        <FolderGit2 data-icon="inline-start" aria-hidden="true" />
      )}
      <span className="truncate">{label}</span>
    </Button>
  );
}

/** The error of the last step, with the read of a creation whose result is unknown. */
function CreationError({ controller }: ControllerProps): ReactElement | null {
  const { error, provider } = controller;
  if (!error && !provider.error) return null;
  return (
    <div className="grid min-w-0 justify-items-start gap-3">
      {error ? (
        <Alert variant="destructive" className="w-full whitespace-pre-line wrap-anywhere">
          {error}
        </Alert>
      ) : null}
      {error && controller.canRecoverCreation ? (
        <Button
          type="button"
          variant="outline"
          disabled={controller.busy}
          onClick={() => void controller.recoverCreation()}
        >
          <RefreshCw data-icon="inline-start" /> Read saved creation progress
        </Button>
      ) : null}
      {provider.error ? (
        <Alert variant="destructive" className="w-full wrap-anywhere">
          {provider.error} Retry the action.
        </Alert>
      ) : null}
    </div>
  );
}

/** The option that keeps the default target branch current. An older host does not have it. */
function BranchUpdateOption({ controller }: ControllerProps): ReactElement | null {
  if (!useBranchAutoUpdateSupport()) return null;
  return (
    <BranchAutoUpdateCard
      description={`Adds new remote commits every ${DEFAULT_BRANCH_AUTO_UPDATE.intervalMinutes} minutes. A folder with local work does not change. Git hooks run. You can change the interval in the repository settings.`}
      checked={controller.updatesBranch}
      disabled={controller.fieldsLocked || controller.createdWorkspaceId !== null}
      onCheckedChange={controller.setUpdatesBranch}
    />
  );
}

function WorkspaceDetailsFields({ controller }: ControllerProps): ReactElement {
  const { validationError, invalidField, provider, targetBranches } = controller;
  const invalidName = invalidField === "workspaceName";
  const invalidId = invalidField === "workspaceId";
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  // An invalid ID keeps the section open, so its field is never hidden behind the error.
  const showAdvanced = isAdvancedOpen || invalidId;
  const isCommitted = controller.createdWorkspaceId !== null;
  return (
    <fieldset disabled={controller.fieldsLocked} className="grid min-w-0 gap-6">
      <div className="grid min-w-0 gap-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <p className="flex min-w-0 flex-1 basis-64 items-center gap-2 text-xs text-muted-foreground">
            {controller.runner.showRunner && controller.runner.runner && (
              <RunnerStatus
                runner={controller.runner.runner}
                compact
                className="mr-1 max-w-[55%] shrink-0 border-r border-border pr-3"
              />
            )}
            <FolderGit2 className="size-4 shrink-0" aria-hidden="true" />
            <output aria-label="Selected repository path" className="min-w-0 font-mono">
              <PathText path={controller.repoPath} />
            </output>
          </p>
          {controller.canLinkAnotherRunner && (
            <Label className="flex items-center gap-2 text-[13px]">
              <Switch
                checked={controller.linkAnotherRunner}
                onCheckedChange={controller.setLinkAnotherRunner}
                disabled={controller.fieldsLocked}
              />
              Link another runner after creation
            </Label>
          )}
        </div>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid min-w-0 content-start gap-2">
            <Label htmlFor="workspace-name">Workspace name</Label>
            <Input
              id="workspace-name"
              className="aria-invalid:border-destructive-border"
              disabled={isCommitted}
              value={controller.workspaceName}
              aria-invalid={invalidName}
              aria-describedby={invalidName ? "workspace-name-error" : undefined}
              onChange={(event) => controller.updateWorkspaceName(event.currentTarget.value)}
            />
            {invalidName ? (
              <p id="workspace-name-error" role="alert" className="text-xs text-destructive">
                {validationError}
              </p>
            ) : null}
          </div>
          <DefaultTargetBranchField
            value={controller.defaultTargetBranch}
            branches={targetBranches.branches}
            isLoading={targetBranches.isLoading}
            error={targetBranches.error}
            disabled={controller.fieldsLocked || isCommitted}
            note={targetBranches.unknownReason}
            onRetry={targetBranches.retry}
            onChange={controller.updateDefaultTargetBranch}
          />
        </div>
        <BranchUpdateOption controller={controller} />
        <Collapsible
          open={showAdvanced}
          onOpenChange={(open) => setIsAdvancedOpen(open || invalidId)}
        >
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 justify-start px-2 text-muted-foreground"
            >
              <ChevronDown
                data-icon="inline-start"
                className={showAdvanced ? "rotate-180" : undefined}
              />
              Advanced
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-2 pt-3">
            <Label htmlFor="workspace-id">Workspace ID</Label>
            <Input
              id="workspace-id"
              className="font-mono aria-invalid:border-destructive-border"
              disabled={isCommitted}
              value={controller.workspaceId}
              aria-invalid={invalidId}
              aria-describedby={invalidId ? "workspace-id-error" : "workspace-id-hint"}
              onChange={(event) => controller.updateWorkspaceId(event.currentTarget.value)}
            />
            {invalidId ? (
              <p id="workspace-id-error" role="alert" className="text-xs text-destructive">
                {validationError}
              </p>
            ) : (
              <p id="workspace-id-hint" className="text-xs text-muted-foreground">
                Agents and MCP clients use this ID. You cannot change it later.
              </p>
            )}
          </CollapsibleContent>
        </Collapsible>
      </div>
      <WorkspaceProviderFields
        provider={provider}
        disabled={controller.busy}
        onSkip={
          controller.canContinue && !machineBlocked(controller)
            ? () => void controller.skipProvider()
            : undefined
        }
      />
      {invalidField === null && validationError ? (
        <Alert variant="destructive" className="wrap-anywhere">
          {validationError}
        </Alert>
      ) : null}
    </fieldset>
  );
}

function WorkspaceModelsFields({
  controller,
  surface,
}: {
  controller: WorkspaceCreationController;
  surface: WorkspaceCreationModelSurface;
}): ReactElement {
  const { defaultModelTouched, modelDraft } = controller;
  const isProposalPending =
    !defaultModelTouched &&
    !modelDraft.defaultModel &&
    surface.catalogResources.some((resource) => resource.isLoading);
  return (
    <div className="grid min-w-0 gap-4">
      <RepositoryModelDefaultsFields
        runnerId={surface.runnerId}
        presentation="creation"
        defaultModelPlaceholder={isProposalPending ? "Loading models…" : undefined}
        selectedRepoConfig={modelDraft}
        availableRuntimeDefinitions={surface.availableRuntimeDefinitions}
        catalogResources={surface.catalogResources}
        favoriteState={surface.favoriteState}
        loadingState={{
          isLoadingSettings: false,
          isSaving: controller.busy || controller.createdWorkspaceId !== null,
        }}
        runtimeDefinitionsError={null}
        modelWarnings={[...surface.errors, ...getModelWarnings(modelDraft, surface)]}
        getCatalogForRuntime={surface.getCatalogForRuntime}
        isCatalogLoadingForRuntime={surface.isCatalogLoadingForRuntime}
        onUpdateSelectedRepoConfig={controller.updateModelDraft}
        onUpdateSelectedRepoAgentDefault={(role, field, value) =>
          controller.updateModelDraft((current) => {
            const roleDefault = current.agentDefaults[role];
            const runtimeKind = roleDefault?.runtimeKind ?? current.defaultModel?.runtimeKind;
            if (!runtimeKind)
              throw new Error("Choose a runtime for this role before setting its model options.");
            return {
              ...current,
              agentDefaults: {
                ...current.agentDefaults,
                [role]: applyRepoAgentDefaultField(
                  {
                    ...ensureDraftAgentDefault(roleDefault),
                    runtimeKind,
                  },
                  field,
                  value,
                ),
              },
            };
          })
        }
        onClearSelectedRepoAgentDefault={(role) =>
          controller.updateModelDraft((current) => ({
            ...current,
            agentDefaults: { ...current.agentDefaults, [role]: undefined },
          }))
        }
        onUpdateSelectedRepoDefaultModel={(field, value) =>
          controller.updateModelDraft((current) => ({
            ...current,
            defaultModel: current.defaultModel
              ? applyRepoAgentDefaultField(current.defaultModel, field, value)
              : current.defaultModel,
          }))
        }
        onClearSelectedRepoDefaultModel={controller.clearDefaultModel}
      />
      {surface.errors.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          onClick={() => void surface.retry()}
        >
          <RefreshCw data-icon="inline-start" /> Retry model list
        </Button>
      ) : null}
    </div>
  );
}
