import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { SettingsRunnersSection } from "@/components/features/settings/settings-runners-section";
import { CloneRepositoryForm } from "./clone-repository-form";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  FolderGit2,
  FolderOpen,
  LoaderCircle,
} from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { DefaultTargetBranchField } from "./default-target-branch-field";
import {
  applyRepoAgentDefaultField,
  ensureDraftAgentDefault,
} from "@/components/features/repository/model-defaults/model-defaults-model";
import { RepositoryModelDefaultsFields } from "@/components/features/repository/model-defaults/repository-model-defaults-fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Stepper, type StepperStep } from "@/components/ui/stepper";
import type { WorkspaceCreationController, WorkspaceCreationStage } from "./use-workspace-creation";
import type { WorkspaceCreationModelSurface } from "./use-workspace-creation-models";
import { getModelWarnings } from "./workspace-model-warnings";
import { WorkspaceProviderFields } from "./workspace-provider-fields";

const STAGES: readonly StepperStep<WorkspaceCreationStage>[] = [
  { id: "repository", title: "Repository", shortTitle: "Repo", description: "Choose a Git folder" },
  {
    id: "provider",
    title: "Git provider",
    shortTitle: "Provider",
    description: "Connect an integration",
  },
  {
    id: "information",
    title: "Workspace details",
    shortTitle: "Details",
    description: "Name and branch",
  },
  { id: "models", title: "Models", description: "Set your defaults" },
];

type WorkspaceCreationFieldsProps = {
  controller: WorkspaceCreationController;
  picker?: ReactNode;
  modelSurface?: WorkspaceCreationModelSurface | undefined;
};

export function WorkspaceCreationFields({
  controller,
  picker,
  modelSurface,
}: WorkspaceCreationFieldsProps): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Stepper steps={STAGES} step={controller.stage} label="Workspace setup stages" fill />
      <fieldset disabled={controller.busy} className="flex min-w-0 flex-col gap-5">
        <WorkspaceCreationStageFields
          controller={controller}
          picker={picker}
          modelSurface={modelSurface}
        />
      </fieldset>
      {controller.stage === "provider" && controller.provider.isStartingSignIn ? (
        <Button
          type="button"
          variant="outline"
          disabled={!controller.canAbandon}
          onClick={() => void controller.abandon()}
        >
          {controller.provider.isCancelling
            ? "Cancelling provider setup..."
            : "Cancel provider setup"}
        </Button>
      ) : null}
      {controller.error || (controller.stage === "information" && controller.validationError) ? (
        <p className="whitespace-pre-line break-words text-sm text-destructive" role="alert">
          {controller.error ?? controller.validationError}
        </p>
      ) : null}
      {controller.stage === "models" && controller.error && controller.canRecoverCreation ? (
        <Button
          type="button"
          variant="outline"
          disabled={controller.busy}
          onClick={() => void controller.recoverCreation()}
        >
          Read saved creation progress
        </Button>
      ) : null}
      {controller.stage !== "provider" && controller.provider.error ? (
        <p role="alert" className="text-sm text-destructive">
          {controller.provider.error} Retry the action.
        </p>
      ) : null}
    </div>
  );
}

export function WorkspaceCreationBackAction({
  controller,
}: {
  controller: WorkspaceCreationController;
}): ReactElement | null {
  if (controller.stage === "repository") return null;
  return (
    <Button
      type="button"
      variant="outline"
      disabled={controller.busy || controller.committed}
      onClick={controller.back}
    >
      <ArrowLeft data-icon="inline-start" /> Back
    </Button>
  );
}

export function WorkspaceCreationSubmitAction({
  controller,
}: {
  controller: WorkspaceCreationController;
}): ReactElement | null {
  if (controller.stage === "repository") {
    return controller.repoPath && !controller.pickerOpen ? (
      <Button type="button" disabled={controller.busy} onClick={controller.reviewRepo}>
        Continue to Git provider <ArrowRight data-icon="inline-end" />
      </Button>
    ) : null;
  }
  if (controller.stage === "provider")
    return (
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={controller.busy}
          onClick={() => void controller.skipProvider()}
        >
          Skip Git provider setup
        </Button>
        <Button
          type="button"
          aria-label="Continue to workspace information"
          disabled={controller.busy}
          onClick={() => void controller.continueProvider()}
        >
          {controller.provider.pending === "Check provider readiness"
            ? "Checking connection…"
            : "Continue"}{" "}
          <ArrowRight data-icon="inline-end" />
        </Button>
      </div>
    );
  if (controller.stage === "information") {
    return (
      <Button type="button" disabled={!controller.canContinue} onClick={controller.next}>
        Continue to models <ArrowRight data-icon="inline-end" />
      </Button>
    );
  }
  let progressLabel = "Open repository";
  if (controller.progress === "creating") progressLabel = "Creating workspace...";
  else if (controller.progress === "saving") progressLabel = "Saving model defaults...";
  else if (controller.progress === "finishing") progressLabel = "Opening repository...";
  const isSubmitting = controller.progress !== "idle";
  return (
    <Button
      type="button"
      disabled={controller.busy || controller.validationError !== null}
      aria-busy={isSubmitting}
      onClick={() => void controller.submit()}
    >
      {isSubmitting ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden="true" />
      ) : (
        <FolderOpen data-icon="inline-start" aria-hidden="true" />
      )}
      {progressLabel}
    </Button>
  );
}

function WorkspaceRepositoryChooser({
  controller,
}: {
  controller: WorkspaceCreationController;
}): ReactElement {
  return (
    <div className="mx-auto flex min-h-56 w-full max-w-2xl flex-col items-start justify-center gap-4 rounded-xl border border-border bg-card p-6 sm:p-8">
      <div className="flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary-emphasis">
        <FolderOpen className="size-6" aria-hidden="true" />
      </div>
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-foreground">Choose a repository</h3>
        <p className="text-sm text-muted-foreground">
          Select the Git folder for this workspace on {controller.runner.runner?.displayName}.
        </p>
      </div>
      {controller.repoPath ? (
        <div className="grid w-full gap-1">
          <Label htmlFor="workspace-selected-repo-path">Selected repository path</Label>
          <Input id="workspace-selected-repo-path" value={controller.repoPath} readOnly />
        </div>
      ) : null}
      <Button type="button" size="lg" className="w-full" onClick={controller.openPicker}>
        <FolderOpen data-icon="inline-start" />
        {controller.repoPath ? "Choose different repository" : "Choose repository folder"}
      </Button>
    </div>
  );
}

/** The chosen repository folder as one muted line, with the full path in its title. */
function WorkspaceRepositoryCaption({ repoPath }: { repoPath: string }): ReactElement {
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <FolderGit2 className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="shrink-0 font-medium text-foreground">Repository</span>
      <span className="min-w-0 truncate font-mono" title={repoPath}>
        {repoPath}
      </span>
    </div>
  );
}

function WorkspaceRepositoryFields({
  controller,
}: {
  controller: WorkspaceCreationController;
}): ReactElement {
  const invalidWorkspaceName = controller.invalidField === "workspaceName";
  const invalidWorkspaceId = controller.invalidField === "workspaceId";
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  // An invalid ID keeps the section open, so its field is never hidden behind the error.
  const showAdvanced = isAdvancedOpen || invalidWorkspaceId;
  const changeAdvancedOpen = (open: boolean): void => {
    setIsAdvancedOpen(open || invalidWorkspaceId);
  };
  const isCommitted = controller.createdWorkspaceId !== null;
  return (
    <div className="grid gap-5 rounded-xl border border-border bg-card p-5 sm:p-6">
      <WorkspaceRepositoryCaption repoPath={controller.repoPath} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="workspace-name">Workspace name</Label>
        <Input
          id="workspace-name"
          className="aria-invalid:border-destructive-border"
          disabled={isCommitted}
          value={controller.workspaceName}
          aria-invalid={invalidWorkspaceName}
          onChange={(event) => controller.updateWorkspaceName(event.currentTarget.value)}
        />
      </div>
      <WorkspaceDefaultTargetBranchField controller={controller} />
      <Collapsible open={showAdvanced} onOpenChange={changeAdvancedOpen}>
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
        <CollapsibleContent className="pt-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="workspace-id">Workspace ID</Label>
            <Input
              id="workspace-id"
              className="font-mono aria-invalid:border-destructive-border"
              disabled={isCommitted}
              value={controller.workspaceId}
              aria-invalid={invalidWorkspaceId}
              aria-describedby="workspace-id-hint"
              onChange={(event) => controller.updateWorkspaceId(event.currentTarget.value)}
            />
            <p id="workspace-id-hint" className="text-xs text-muted-foreground">
              Agents and MCP clients use this ID. You cannot change it later.
            </p>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function WorkspaceDefaultTargetBranchField({
  controller,
}: {
  controller: WorkspaceCreationController;
}): ReactElement {
  const { branches, unknownReason, isLoading, error, retry } = controller.targetBranches;
  return (
    <DefaultTargetBranchField
      value={controller.defaultTargetBranch}
      branches={branches}
      isLoading={isLoading}
      error={error}
      disabled={controller.busy || controller.createdWorkspaceId !== null}
      note={unknownReason}
      onRetry={retry}
      onChange={controller.updateDefaultTargetBranch}
    />
  );
}

function WorkspaceModelsFields({
  controller,
  surface,
}: {
  controller: WorkspaceCreationController;
  surface?: WorkspaceCreationModelSurface | undefined;
}): ReactElement {
  if (!surface)
    return (
      <p className="text-sm text-muted-foreground">
        Model choices are unavailable. You can open this repository without defaults.
      </p>
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <WorkspaceRepositoryCaption repoPath={controller.repoPath} />
        <span>Choose defaults for this workspace. You can leave every choice blank.</span>
      </div>
      <RepositoryModelDefaultsFields
        presentation="creation"
        showNamingModel
        selectedRepoConfig={controller.modelDraft}
        availableRuntimeDefinitions={surface.availableRuntimeDefinitions}
        catalogResources={surface.catalogResources}
        favoriteState={surface.favoriteState}
        loadingState={{
          isLoadingRuntimeDefinitions: surface.isLoadingRuntimeDefinitions,
          isLoadingCatalog: surface.isLoadingCatalog,
          isLoadingSettings: false,
          isSaving: controller.busy || controller.createdWorkspaceId !== null,
        }}
        runtimeDefinitionsError={null}
        modelWarnings={[...surface.errors, ...getModelWarnings(controller.modelDraft, surface)]}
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
        <Button type="button" variant="outline" onClick={() => void surface.retry()}>
          Retry model list
        </Button>
      ) : null}
    </div>
  );
}

function WorkspaceCreationStageFields({
  controller,
  picker,
  modelSurface,
}: WorkspaceCreationFieldsProps): ReactNode {
  switch (controller.stage) {
    case "repository":
      return (
        <>
          <RunnerPicker
            choice={controller.runner}
            onSelect={(id) => void controller.chooseRunner(id)}
            disabled={controller.busy}
          />
          {controller.runner.list?.runners.length === 0 ? <SettingsRunnersSection /> : null}
          {controller.runner.ready && controller.runner.runner ? (
            <>
              <CloneRepositoryForm
                key={controller.runner.runner.runnerId}
                runner={controller.runner.runner}
                onClone={controller.clone}
                pending={controller.cloning}
                disabled={controller.busy}
              />
              {picker !== undefined && controller.pickerOpen ? (
                picker
              ) : (
                <WorkspaceRepositoryChooser controller={controller} />
              )}
            </>
          ) : null}
        </>
      );
    case "provider":
      return <WorkspaceProviderFields provider={controller.provider} disabled={controller.busy} />;
    case "information":
      return <WorkspaceRepositoryFields controller={controller} />;
    case "models":
      return <WorkspaceModelsFields controller={controller} surface={modelSurface} />;
  }
}
