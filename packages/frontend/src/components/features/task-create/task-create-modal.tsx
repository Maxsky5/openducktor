import { Combobox } from "@/components/ui/combobox";
import { ArrowLeft, ArrowRight, Flag, Loader2, RotateCcw, SquarePlus, Save } from "lucide-react";
import { type ReactElement, useEffect, useId, useRef } from "react";
import { preloadVisualEditor } from "@/components/features/task-description-editor/task-description-visual-editor-loader";
import { IssueTypeGrid } from "@/components/features/task-composer/issue-type-grid";
import { TaskComposerStepper } from "@/components/features/task-composer/task-composer-stepper";
import { TaskDetailsForm } from "@/components/features/task-composer/task-details-form";
import { TaskDocumentEditor } from "@/components/features/task-composer/task-document-editor";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { TaskEditSectionSwitcher } from "@/components/features/task-composer/task-edit-section-switcher";
import { TaskCreateDiscardDialog } from "@/components/features/task-create/task-create-discard-dialog";
import {
  TaskCreateWorkspaceHint,
  TaskCreateWorkspacePicker,
} from "@/components/features/task-create/task-create-workspace-picker";
import type { TaskCreateWorkspacePicker as TaskCreateWorkspacePickerModel } from "@openducktor/frontend-core/tasks/create/use-task-create-workspace";
import { WorkflowPicker } from "@/components/features/task-create/workflow-picker";
import { useTaskCreateModalController } from "@/components/features/task-create/use-task-create-modal-controller";
import type { TaskCreateDestination } from "@openducktor/frontend-core/tasks/create/use-task-create-workspace";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { returnFocusOnClose } from "@/components/ui/open-dialogs";
import { cn } from "@/lib/utils";
import type { EditTaskSection } from "@openducktor/frontend-core/tasks/create/task-composer-types";
import {
  workflowArtifactLabel,
  workflowArtifactShortLabel,
  workflowDocumentPlaceholder,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";

type TaskCreateModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: TaskCard[];
  task?: TaskCard | null;
  destination?: TaskCreateDestination | null;
  initialTitle?: string;
  /** The workflow that a new task starts with. */
  initialWorkflowId?: string | null;
  initialEditSection?: EditTaskSection;
  /** Opens this form again after a failed background save. The failure message offers it. */
  onReopen?: () => void;
};

type TaskCreateModalController = ReturnType<typeof useTaskCreateModalController>;

function TaskCreateModalFooterActions({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  if (controller.mode === "create" && controller.step !== "details")
    return <StepFooterActions controller={controller} />;
  return controller.isEditingDocument ? (
    <TaskDocumentFooterActions controller={controller} />
  ) : (
    <TaskSubmitFooterActions controller={controller} />
  );
}

/** Back and Continue of the type and workflow steps of a new task. */
function StepFooterActions({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  const { stepBefore, stepAfter } = controller;
  return (
    <>
      {stepBefore ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => controller.setStep(stepBefore)}
          disabled={controller.isFormDisabled}
        >
          <ArrowLeft className="size-4" />
          Back
        </Button>
      ) : null}
      {stepAfter ? (
        <Button
          type="button"
          className="-order-1 sm:order-none"
          onClick={() => controller.setStep(stepAfter)}
          disabled={controller.isFormDisabled}
        >
          Continue
          <ArrowRight className="size-4" />
        </Button>
      ) : null}
    </>
  );
}

function TaskDocumentFooterActions({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  const isSaving = controller.isSavingDocument === controller.activeDocumentSection;
  const section = controller.activeDocumentSection;
  let saveLabel = "Saving…";
  if (!isSaving)
    saveLabel = section
      ? `Save ${workflowArtifactShortLabel(section, controller.taskWorkflow!)}`
      : "Save";

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={controller.discardCurrentDocumentDraft}
        disabled={controller.isFormDisabled || !controller.isActiveDocumentDirty}
      >
        <RotateCcw className="size-4" />
        Revert
      </Button>
      <Button
        type="button"
        className="-order-1 sm:order-none"
        onClick={() => void controller.saveActiveDocument()}
        disabled={
          controller.isFormDisabled ||
          !controller.taskId ||
          !controller.activeDocument ||
          !controller.activeDocument.loaded ||
          controller.activeDocument.isLoading ||
          controller.activeDraft.trim().length === 0 ||
          !controller.isActiveDocumentDirty
        }
      >
        {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
        {saveLabel}
      </Button>
    </>
  );
}

function TaskSubmitFooterActions({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  // The form closes as the save starts, so the button shows no pending state.
  const SubmitIcon = controller.mode === "create" ? Flag : Save;
  const submitLabel = controller.mode === "create" ? "Create task" : "Save changes";

  return (
    <>
      {controller.mode === "create" && controller.stepBefore ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => controller.stepBefore && controller.setStep(controller.stepBefore)}
          disabled={controller.isFormDisabled}
        >
          <ArrowLeft className="size-4" />
          Back
        </Button>
      ) : null}
      <Button
        type="button"
        className="-order-1 sm:order-none"
        onClick={() => void controller.submit()}
        disabled={
          controller.isFormDisabled ||
          controller.destinationError !== null ||
          !controller.state.title.trim()
        }
      >
        <SubmitIcon className="size-4" />
        {submitLabel}
      </Button>
    </>
  );
}

function TaskCreateModalSectionNavigation({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  if (controller.mode === "create") {
    return (
      <TaskComposerStepper
        steps={controller.steps}
        step={controller.step}
        // The stepper opens a step that the user already passed, never one ahead.
        onStepChange={controller.setStep}
      />
    );
  }
  if (!controller.taskWorkflow) return <span />;
  return (
    <TaskEditSectionSwitcher
      taskWorkflow={controller.taskWorkflow}
      section={controller.editSection}
      dirtyDocuments={controller.dirtyDocuments}
      disabled={controller.isFormDisabled}
      onSectionChange={controller.requestSectionChange}
    />
  );
}

/** The type step, then the workflow step while several workflows take the picked type. */
function NewTaskChoiceStep({
  controller,
}: {
  controller: TaskCreateModalController;
}): ReactElement {
  const issueType = controller.selectedCreateIssueType;
  if (controller.isTypeStepVisible || issueType === null)
    return (
      <IssueTypeGrid
        className="mb-5"
        choices={controller.typeStepChoices}
        selectedIssueType={issueType}
        onSelectIssueType={controller.selectCreateIssueType}
      />
    );
  return (
    <WorkflowPicker
      workflows={controller.workflowsForType}
      defaultWorkflowId={controller.defaultWorkflowId}
      issueType={issueType}
      selectedWorkflowId={controller.taskWorkflow?.reference.id}
      onSelect={controller.selectWorkflow}
      onContinue={() => controller.setStep("details")}
    />
  );
}

/** Why the form has no task workflow yet: a read error, a workflow that is gone, or the read. */
const workflowStatusText = ({ workflowRead }: TaskCreateModalController): string =>
  workflowRead.error ?? workflowRead.selectionError ?? "Loading task workflow...";

function TaskCreateModalSectionContent({
  controller,
  task,
}: {
  controller: TaskCreateModalController;
  task: TaskCard | null;
}): ReactElement {
  // The type and workflow steps read the offered workflows only, so a picked workflow that is no
  // longer enabled never hides them.
  if (controller.isTypeStepVisible || controller.isWorkflowStepVisible)
    return <NewTaskChoiceStep controller={controller} />;
  if (!controller.taskWorkflow) return <p role="status">{workflowStatusText(controller)}</p>;
  const section = controller.activeDocumentSection;
  if (controller.mode === "edit" && section) {
    return (
      <TaskDocumentEditor
        key={section}
        title={workflowArtifactLabel(section, controller.taskWorkflow!)}
        subtitle={`Edit the ${workflowArtifactLabel(section, controller.taskWorkflow!).toLowerCase()} markdown for this task.`}
        placeholder={workflowDocumentPlaceholder(section, controller.taskWorkflow!)}
        markdown={controller.activeDraft}
        view={controller.views[section] ?? "split"}
        onViewChange={(nextView) => controller.setDocumentView(section, nextView)}
        updatedAt={controller.activeDocument?.updatedAt ?? null}
        isLoading={controller.activeDocument?.isLoading ?? false}
        isSaving={controller.isSavingDocument === section}
        error={controller.activeDocument?.error ?? null}
        hasUnsavedChanges={controller.isActiveDocumentDirty}
        onMarkdownChange={(value) => controller.updateDocumentDraft(section, value)}
        onRetryLoad={() => {
          void controller.loadDocumentSection(section, true);
        }}
      />
    );
  }
  return (
    <TaskDetailsForm
      issueTypeChoices={controller.issueTypeChoices}
      workflow={controller.workflowSummary}
      issueTypeAction={controller.issueTypeAction}
      disabled={controller.isSaveOrRecoveryLocked}
      state={controller.state}
      priorityOptions={controller.priorityOptions}
      knownLabels={controller.knownLabels}
      labelsError={controller.labelsError}
      onStateChange={controller.updateState}
      workspaceId={controller.workspaceId}
      taskId={controller.taskId}
      issueImageContext={
        controller.workspaceId && task?.sourceIssue
          ? {
              workspaceId: controller.workspaceId,
              sourceId: task.sourceIssue.sourceId,
              providerId: task.sourceIssue.providerId,
              taskId: task.id,
            }
          : undefined
      }
      onDescriptionImageUpload={controller.stageDescriptionImage}
      descriptionAssetUploads={controller.descriptionAssetUploads}
      descriptionAssetPreviews={controller.descriptionAssetPreviews}
    />
  );
}

const createDescription = ({ target }: TaskCreateWorkspacePickerModel): string =>
  target ? `Create a task in ${target.workspaceName}.` : "Choose a workspace for the task.";

export function TaskCreateModal({
  open,
  onOpenChange,
  tasks,
  task = null,
  destination = null,
  initialTitle = "",
  initialWorkflowId = null,
  initialEditSection = "details",
  onReopen,
}: TaskCreateModalProps): ReactElement {
  const openerRef = useRef<HTMLElement | null>(null);
  const hintId = useId();
  // The details step shows the Visual editor, so its code loads while the user picks a type.
  useEffect(preloadVisualEditor, []);
  const controller = useTaskCreateModalController({
    open,
    onOpenChange,
    tasks,
    task,
    destination,
    initialTitle,
    initialWorkflowId,
    initialEditSection,
    onReopen,
  });
  return (
    <>
      <Dialog open={open} onOpenChange={controller.onDialogOpenChange}>
        <DialogContent
          loading={
            controller.activeDocument?.isLoading === true &&
            !controller.activeDocument.loaded &&
            !controller.isBusy
          }
          loadingLabel="Loading document…"
          className="grid max-h-[92vh] max-w-6xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0"
          onOpenAutoFocus={() => {
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={returnFocusOnClose(() => openerRef.current)}
        >
          <DialogHeader className="border-b border-border px-5 py-4 pr-14">
            {/* The picker sits on the title line, outside the disabled form, so a workspace with a
                broken workflow does not trap the user. */}
            <div className="flex min-w-0 items-center gap-1">
              <DialogTitle className="flex shrink-0 items-center gap-2">
                <SquarePlus className="size-4 text-muted-foreground" aria-hidden="true" />
                {controller.mode === "create" ? "Create task" : "Edit task"}
              </DialogTitle>
              {controller.workspacePicker ? (
                <TaskCreateWorkspacePicker picker={controller.workspacePicker} hintId={hintId} />
              ) : null}
            </div>
            {controller.workspacePicker ? (
              <>
                <TaskCreateWorkspaceHint picker={controller.workspacePicker} hintId={hintId} />
                <DialogDescription className="sr-only">
                  {createDescription(controller.workspacePicker)}
                </DialogDescription>
              </>
            ) : (
              <DialogDescription>
                {`Edit the details and documents of ${task?.id ?? "this task"}.`}
              </DialogDescription>
            )}
            {controller.workflowSources ? <WorkflowSource controller={controller} /> : null}
          </DialogHeader>

          <fieldset
            disabled={controller.isFormDisabled}
            className="flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0"
          >
            <DialogBody className="flex min-h-0 flex-col overflow-hidden">
              <div
                className={cn(
                  "min-h-0 flex-1 overflow-y-auto space-y-4 px-5 py-4 transition-opacity",
                  controller.isFormDisabled ? "opacity-55" : "opacity-100",
                  controller.isBusy && "cursor-wait",
                )}
              >
                <TaskCreateModalSectionNavigation controller={controller} />
                <LocalImageRunnerContext value={task?.runnerId ?? null}>
                  <TaskCreateModalSectionContent controller={controller} task={task} />
                </LocalImageRunnerContext>
              </div>
            </DialogBody>
          </fieldset>

          <DialogFooter className="mt-0 border-t border-border px-5 py-4">
            <Button
              type="button"
              variant="outline"
              onClick={controller.close}
              disabled={controller.isBusy}
            >
              Close
            </Button>

            <div className="flex w-full min-w-0 flex-col gap-2 [&>button]:w-full sm:w-auto sm:flex-row sm:items-center sm:[&>button]:w-auto">
              {controller.footerError ? (
                <p className="-order-2 text-sm text-destructive-muted sm:order-none">
                  {controller.footerError}
                </p>
              ) : null}

              <TaskCreateModalFooterActions controller={controller} />
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TaskCreateDiscardDialog
        open={controller.pendingDiscardIntent !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            controller.clearPendingDiscardIntent();
          }
        }}
        onKeepEditing={controller.clearPendingDiscardIntent}
        onDiscardChanges={controller.confirmDiscard}
      />
    </>
  );
}

function WorkflowSource({ controller }: { controller: TaskCreateModalController }) {
  const id = useId();
  const { workflowSources: source, workflowRead } = controller;
  if (!source) return null;
  const issues = source.reason ?? workflowRead.repositoryIssues?.join(" ");
  return (
    <div className="grid gap-1.5 sm:grid-cols-[minmax(12rem,20rem)_1fr] sm:items-center">
      <span id={id} className="sr-only">
        Workflow source
      </span>
      <Combobox
        triggerAriaLabelledBy={id}
        value={source.value}
        disabled={controller.isBusy}
        wrapLabels
        searchable={source.runnerCount > 5}
        options={source.options}
        onValueChange={source.select}
      />
      <div className="text-xs text-muted-foreground">
        {issues ? (
          <p role="status">{issues}</p>
        ) : source.runnerName ? (
          <p>
            Repository workflows come from {source.runnerName}. Choose where to run the task at
            launch.
          </p>
        ) : (
          <p>To include repository workflows, choose a trusted checkout.</p>
        )}
        {source.runnerId && !source.reason ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={controller.isBusy}
            onClick={() => void workflowRead.retry()}
          >
            Refresh workflows
          </Button>
        ) : null}
      </div>
    </div>
  );
}
