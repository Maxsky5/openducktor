import { DEFAULT_BRANCH_AUTO_UPDATE } from "@openducktor/contracts";
import { useBranchAutoUpdateSupport } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { ArrowLeft, ArrowRight, ChevronDown, FolderGit2, RefreshCw } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { ModelSlotField } from "@/components/features/repository/model-defaults/model-slot-field";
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
import type { WorkspaceCreationStage } from "./use-workspace-creation";
import type {
  WorkspaceCreationController,
  WorkspaceCreationModelSurface,
} from "./use-workspace-creation-models";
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
  {
    id: "models",
    title: "Default model",
    shortTitle: "Model",
    description: "Used for new sessions",
  },
];

type ControllerProps = { controller: WorkspaceCreationController };

/** The model step shows only while no global default model applies. */
export function WorkspaceCreationStepper({
  controller: { stage, asksDefaultModel },
}: ControllerProps) {
  const steps = asksDefaultModel ? STAGES : STAGES.filter(({ id }) => id !== "models");
  return (
    <div className="-mx-1 min-w-0">
      <Stepper steps={steps} step={stage} label="Workspace setup stages" fill />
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
          <>
            <WorkspaceDetailsFields controller={controller} />
            <ModelSettingsError controller={controller} />
            <CreationError controller={controller} />
          </>
        ) : (
          <fieldset disabled={controller.fieldsLocked} className="grid min-w-0 gap-4">
            <DefaultModelField controller={controller} surface={models} />
            <CreationError controller={controller} />
          </fieldset>
        )}
      </>
    ),
    action:
      stage === "details" && controller.asksDefaultModel ? (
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
  const fromDetails = controller.stage === "details";
  const isSubmitting = controller.progress !== "idle" || (fromDetails && controller.continuing);
  let label = "Create workspace";
  if (controller.progress === "creating") label = "Creating workspace...";
  else if (controller.progress === "finishing") label = "Opening workspace...";
  return (
    <Button
      type="button"
      className="min-w-0 max-w-full"
      disabled={
        controller.busy ||
        controller.validationError !== null ||
        machineBlocked(controller) ||
        (fromDetails && !controller.canContinue)
      }
      aria-busy={isSubmitting}
      onClick={() => void (fromDetails ? controller.next() : controller.submit())}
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

/** The details step cannot continue before it knows if a global default model applies. */
function ModelSettingsError({ controller }: ControllerProps): ReactElement | null {
  if (!controller.modelSettingsError) return null;
  return (
    <Alert variant="destructive" className="wrap-anywhere">
      Could not read the default models. {controller.modelSettingsError}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2 justify-self-start"
        onClick={controller.retryModelSettings}
      >
        <RefreshCw data-icon="inline-start" /> Retry
      </Button>
    </Alert>
  );
}

/** The error of the last step, with the read of a creation whose result is unknown. */
function CreationError({ controller }: ControllerProps): ReactElement | null {
  const { error, provider, stage } = controller;
  // The provider fields of the details step show their own error.
  const providerError = stage === "details" ? null : provider.error;
  if (!error && !providerError) return null;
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
      {providerError ? (
        <Alert variant="destructive" className="w-full wrap-anywhere">
          {providerError} Retry the action.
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

/** Asks for the default model of all runners. */
function DefaultModelField({
  controller,
  surface,
}: {
  controller: WorkspaceCreationController;
  surface: WorkspaceCreationModelSurface;
}): ReactElement {
  const labelId = useId();
  return (
    <div className="grid min-w-0 gap-4">
      <div role="group" aria-labelledby={labelId} className="grid max-w-xl min-w-0 gap-2">
        <h3 id={labelId} className="text-sm font-semibold text-foreground">
          Default model
        </h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {controller.savesForAllRunners
            ? "You can change it later in Settings > Models."
            : "New sessions in this repository start with this model."}
        </p>
        <ModelSlotField
          sources={surface.sources}
          runtimeDefinitions={surface.runtimeDefinitions}
          slot={{ kind: "default" }}
          value={controller.defaultModel}
          effective={null}
          isLoading={controller.isProposalPending}
          readOnly={controller.busy || controller.createdWorkspaceId !== null}
          onChange={controller.chooseDefaultModel}
        />
      </div>
      {surface.errors.length > 0 ? (
        <Alert variant="warning" className="text-xs wrap-anywhere">
          {surface.errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 justify-self-start"
            onClick={() => void surface.retry()}
          >
            <RefreshCw data-icon="inline-start" /> Retry model list
          </Button>
        </Alert>
      ) : null}
    </div>
  );
}
