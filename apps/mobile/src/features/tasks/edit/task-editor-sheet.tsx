import { RunnerIcon } from "@/features/runners/runner-field";
import { Icon } from "@/ui/icon";
import { MenuSelect } from "@/ui/form-rows";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { workflowDocumentPlaceholder } from "@openducktor/workflows";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { WorkspaceRecord } from "@openducktor/contracts";
import {
  TasksStateContext,
  useRequiredContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { RESULT_UNKNOWN_TITLE } from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useGlobalRemoveWorktreeOnClose } from "@openducktor/frontend-core/queries/use-global-remove-worktree-on-close";
import type { DeviceFileReference } from "@openducktor/frontend-core/platform/device-file";
import { useTaskCreateModalController } from "@openducktor/frontend-core/tasks/create/use-task-create-modal-controller";
import {
  PRIORITY_OPTIONS,
  REMOVE_WORKTREE_ON_CLOSE_LABEL,
  removeWorktreeOnCloseChoiceKey,
  removeWorktreeOnCloseChoices,
} from "@openducktor/frontend-core/tasks/create/task-composer-options";
import type { TaskWorkflowSummary } from "@openducktor/frontend-core/tasks/create/task-composer-types";
import { taskDescriptionImageError } from "@openducktor/frontend-core/tasks/operations/use-task-description-asset-operations";
import { usePreventRemove, useNavigation, useRouter } from "expo-router";
import {
  memo,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import type { KeyboardAwareScrollViewRef } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { useCommandGate } from "@/host-session/active-session-context";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { routes } from "@/navigation/routes";
import { SheetScreen } from "@/navigation/sheet-screen";
import { readPickedFileBase64 } from "@/platform/attachment-stager";
import { pickDocuments, pickLibraryImages } from "@/platform/device-files";
import { ActionForm } from "@/ui/action-form";
import { Button } from "@/ui/button";
import { useConfirmDiscard } from "@/ui/confirm-discard";
import { SegmentedControl } from "@/ui/fields";
import { Screen } from "@/ui/screen";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useAnnounce } from "@/ui/use-announce";
import { ComposerStepper, EditSectionSwitcher } from "./composer-navigation";
import { pickedImagePreviewUri, releasePickedImagePreview } from "./description-image-files";
import {
  collectDescriptionAssetIds,
  insertAtCursor,
  removeDescriptionAssetImages,
  TASK_IMAGE_PICKER_TYPES,
  taskImageMarkdown,
} from "./description-assets";
import { DocumentEditor } from "./document-editor";
import { FieldInput, FormField, ToolbarButton } from "./form-parts";
import { IssueTypeGrid, IssueTypeSummary } from "./issue-type-grid";
import { LabelsField } from "./labels-field";
import { MarkdownEditorField } from "./markdown-editor-field";
import { taskEditorSaveDisabled } from "./task-editor-model";
import { TaskWorkspaceField } from "./task-workspace-field";
import { WorkflowPicker } from "./workflow-picker";
import { closeScreen } from "@/navigation/close-screen";

const PRIORITY_CHOICES = PRIORITY_OPTIONS.map((option) => ({
  value: String(option.value),
  label: option.label,
}));

type EditorController = ReturnType<typeof useTaskCreateModalController<DeviceFileReference>>;
type ConfirmDiscard = ReturnType<typeof useConfirmDiscard>;

/**
 * Asks before the controller drops edits. The controller makes new callbacks on each render, so
 * the confirmation reads the latest ones.
 */
const useDiscardConfirmation = (
  controller: EditorController,
  confirmDiscard: ConfirmDiscard,
): void => {
  const { pendingDiscardIntent } = controller;
  const discardActions = useRef({
    confirmDiscard: controller.confirmDiscard,
    clearPendingDiscardIntent: controller.clearPendingDiscardIntent,
  });
  useEffect(() => {
    discardActions.current = {
      confirmDiscard: controller.confirmDiscard,
      clearPendingDiscardIntent: controller.clearPendingDiscardIntent,
    };
  });
  useEffect(() => {
    if (!pendingDiscardIntent) return;
    void confirmDiscard({
      title: "Discard changes?",
      message:
        pendingDiscardIntent.type === "close-modal"
          ? "Your changes have not been saved."
          : "Your changes to this document have not been saved.",
    }).then((confirmed) => {
      if (confirmed) void discardActions.current.confirmDiscard();
      else discardActions.current.clearPendingDiscardIntent();
    });
  }, [confirmDiscard, pendingDiscardIntent]);
};

/**
 * Puts picked images into the description at the caret. Only an image insert reads the caret, so
 * a caret move does not render the sheet again.
 */
const useDescriptionImages = (controller: EditorController) => {
  const cursor = useRef<number | null>(null);
  const onCursorChange = useCallback((at: number) => {
    cursor.current = at;
  }, []);
  const [pickError, setPickError] = useState<string | null>(null);
  const { stageDescriptionImage, updateState } = controller;
  const descriptionRef = useRef(controller.state.description);
  useEffect(() => {
    descriptionRef.current = controller.state.description;
  }, [controller.state.description]);
  const addImages = useCallback(
    async (source: "library" | "files") => {
      setPickError(null);
      // The description gives up the focus, so Android does not open the keyboard over the sheet
      // when the picker closes.
      blurFocusedField();
      let files: DeviceFileReference[];
      try {
        files =
          source === "library"
            ? await pickLibraryImages({ multiple: true })
            : await pickDocuments({ types: TASK_IMAGE_PICKER_TYPES, multiple: true });
      } catch (cause) {
        setPickError(`The images could not open. ${errorMessage(cause)}`);
        return;
      }
      let text = descriptionRef.current;
      let at = cursor.current ?? text.length;
      for (const file of files) {
        const invalid = taskDescriptionImageError(file);
        if (invalid) {
          setPickError(`${file.name}: ${invalid}`);
          continue;
        }
        try {
          // One image stages at a time, so the app holds one file in memory, and the images go
          // into the description in the order that the user picked them.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const staged = await stageDescriptionImage(file);
          const inserted = insertAtCursor(text, at, taskImageMarkdown(file.name, staged.assetId));
          text = inserted.text;
          at = inserted.cursor;
          descriptionRef.current = text;
          updateState({ description: text });
        } catch (cause) {
          setPickError(`${file.name}: ${errorMessage(cause)}`);
        }
      }
      cursor.current = at;
    },
    [stageDescriptionImage, updateState],
  );
  return useMemo(
    () => ({ onCursorChange, pickError, addImages }),
    [addImages, onCursorChange, pickError],
  );
};

/**
 * Close, Back, and the iOS swipe ask before they drop edits. A running save blocks them, and a
 * save or a confirmed discard calls `allowRemovalRef` so the sheet can close.
 */
const useEditorClose = (
  controller: EditorController,
  confirmDiscard: ConfirmDiscard,
  allowRemovalRef: RefObject<() => void>,
) => {
  const { close, isBusy, isActiveDocumentDirty } = controller;
  const dirty =
    controller.isTaskDraftDirty || Object.values(controller.dirtyDocuments).some(Boolean);
  const requestClose = useCallback(() => {
    // For an unsaved open document, the controller asks once through its discard intent.
    if (!dirty || isActiveDocumentDirty) {
      void close();
      return;
    }
    void confirmDiscard({
      title: "Discard changes?",
      message: "Your changes have not been saved.",
    }).then((confirmed) => {
      if (confirmed) void close();
    });
  }, [close, confirmDiscard, dirty, isActiveDocumentDirty]);
  const disablePrevention = usePreventRemove(dirty || isBusy, () => {
    if (!isBusy) requestClose();
  });
  useEffect(() => {
    allowRemovalRef.current = disablePrevention;
  }, [allowRemovalRef, disablePrevention]);
  return requestClose;
};

/** The footer action of the open section: create or save the task, or save the open document. */
const primaryActionLabel = (controller: EditorController): string | null => {
  if (controller.mode === "create" && controller.step !== "details") return null;
  if (controller.activeDocumentSection) {
    const artifact = controller.taskWorkflow?.definition.artifacts.find(
      ({ id }) => id === controller.activeDocumentSection,
    );
    const label = artifact?.shortLabel ?? artifact?.label ?? controller.activeDocumentSection;
    return `${controller.isSavingDocument ? "Saving" : "Save"} ${label}`;
  }
  // The sheet closes as the task save starts, so the button shows no pending state.
  return controller.mode === "create" ? "Create task" : "Save changes";
};

/**
 * New task and Edit task. Edit also edits the Spec Document and the Implementation Plan. The
 * shared controller blocks a save when the live task shows a newer task or document version. The
 * footer has Cancel and the action of the open section, as the desktop dialog footer.
 */
export function TaskEditorSheet({
  workspace,
  task,
}: {
  workspace: WorkspaceRecord;
  task: TaskCard | null;
}): ReactElement {
  const navigation = useNavigation();
  const router = useRouter();
  const { selectWorkspace } = useMobileWorkspaces();
  const gate = useCommandGate();
  const confirmDiscard = useConfirmDiscard();
  const { tasks } = useRequiredContext(TasksStateContext, "TaskEditorSheet");
  const destination = useMemo(
    () =>
      task ? null : { workspaceId: workspace.workspaceId, workspaceName: workspace.workspaceName },
    [task, workspace.workspaceId, workspace.workspaceName],
  );
  // The back guard of `useEditorClose` must let a save or a confirmed discard close the sheet.
  const allowRemovalRef = useRef<() => void>(() => {});
  // The sheet stays mounted while it leaves, so the form learns that it closed from this state.
  const [closing, setClosing] = useState(false);
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (open) return;
      setClosing(true);
      allowRemovalRef.current();
      closeScreen(navigation);
    },
    [navigation],
  );
  const controller = useTaskCreateModalController<DeviceFileReference>({
    open: !closing,
    onOpenChange,
    tasks,
    task,
    destination,
    offerWorkflowChoice: true,
    readFileBase64: readPickedFileBase64,
    createPreviewUrl: pickedImagePreviewUri,
    revokePreviewUrl: releasePickedImagePreview,
    collectAssetIds: collectDescriptionAssetIds,
    removeAssetImages: removeDescriptionAssetImages,
    // The sheet is gone when a background save fails, so Reopen opens its route again. Both
    // routes show only the selected workspace, which can have changed since the save.
    onReopen: () => {
      selectWorkspace(workspace.workspaceId);
      router.push(
        task
          ? routes.editTask(workspace.workspaceId, task.id)
          : routes.newTask(workspace.workspaceId),
      );
    },
  });
  const { mode, editSection, step, isFormDisabled, isBusy } = controller;
  const scrollRef = useRef<KeyboardAwareScrollViewRef>(null);
  useLayoutEffect(() => {
    if (mode === "create") scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [mode, step]);
  useDiscardConfirmation(controller, confirmDiscard);
  const images = useDescriptionImages(controller);
  const requestClose = useEditorClose(controller, confirmDiscard, allowRemovalRef);
  const imageContext = useMemo(() => taskImageContext(workspace, task), [task, workspace]);
  const primaryLabel = primaryActionLabel(controller);
  const titleMissing = editSection === "details" && controller.state.title.trim().length === 0;

  return (
    <SheetScreen
      loading={
        controller.activeDocument?.isLoading === true &&
        !controller.activeDocument.loaded &&
        !controller.isBusy
      }
      loadingLabel="Loading document…"
      title={mode === "create" ? "Create task" : "Edit task"}
      onClose={requestClose}
      closable={!isBusy}
    >
      <Screen background="sheet">
        <ActionForm
          scrollRef={scrollRef}
          note={editorNote({ shown: primaryLabel !== null, commandsOpen: gate.open, titleMissing })}
          primary={
            primaryLabel ? <EditorSaveButton controller={controller} label={primaryLabel} /> : null
          }
        >
          <View style={styles.content}>
            {mode === "create" ? (
              <CreateIntro controller={controller} />
            ) : (
              <EditIntro controller={controller} taskId={task?.id ?? null} />
            )}
            {/* Keep this native view, so the dimmed opacity of a save does not move the fields. A task
                save then closes the sheet. See react-native-screens#5202 under Design system in the
                mobile README. */}
            <View collapsable={false} style={[styles.body, isFormDisabled && styles.disabled]}>
              <LocalImageRunnerContext value={task?.runnerId ?? null}>
                <EditorContent
                  controller={controller}
                  imageContext={imageContext}
                  images={images}
                />
              </LocalImageRunnerContext>
            </View>
            {controller.footerError ? (
              <Callout
                tone={controller.footerErrorOutcomeUnknown ? "warning" : "destructive"}
                title={controller.footerErrorOutcomeUnknown ? RESULT_UNKNOWN_TITLE : "Not saved"}
                message={controller.footerError}
              />
            ) : null}
          </View>
        </ActionForm>
      </Screen>
    </SheetScreen>
  );
}

/** Creates or saves the task, or saves the open document, with the desktop save rules. */
function EditorSaveButton({
  controller,
  label,
}: {
  controller: EditorController;
  label: string;
}): ReactElement {
  const isTaskSection = controller.editSection === "details";
  const { activeDocument } = controller;
  const documentSaveBlocked = !activeDocument || !activeDocument.loaded || activeDocument.isLoading;
  const saveDisabled = taskEditorSaveDisabled({
    busy: controller.isBusy,
    locked: controller.isSaveOrRecoveryLocked,
    documentSection: !isTaskSection,
    title: controller.state.title,
    beforeDetails: controller.mode === "create" && controller.step !== "details",
    workflowPending: controller.workflowRead.pending,
    destinationError: controller.destinationError !== null,
    documentDirty: controller.isActiveDocumentDirty,
    documentDraft: controller.activeDraft,
  });
  return (
    <Button
      label={label}
      icon={controller.mode === "create" && isTaskSection ? "flag" : "save"}
      size="lg"
      loading={!isTaskSection && controller.isSavingDocument !== null}
      command
      disabled={saveDisabled || (!isTaskSection && documentSaveBlocked)}
      onPress={() => void (isTaskSection ? controller.submit() : controller.saveActiveDocument())}
      fill
    />
  );
}

/** Why the footer action waits, under the footer rule. */
const editorNote = ({
  shown,
  commandsOpen,
  titleMissing,
}: {
  shown: boolean;
  commandsOpen: boolean;
  titleMissing: boolean;
}): string | null => {
  if (!shown) return null;
  if (!commandsOpen)
    return "You can keep editing. Saving is available when the host connection is live.";
  return titleMissing ? "Enter a title." : null;
};

/** The images of an edited task load through the host, and those of its source issue too. */
const taskImageContext = (workspace: WorkspaceRecord, task: TaskCard | null) =>
  task
    ? {
        workspaceId: workspace.workspaceId,
        taskId: task.id,
        issue: task.sourceIssue ? { providerId: task.sourceIssue.providerId } : null,
      }
    : null;

const NO_RUNNER = "none";
const NO_RUNNER_MARK = <Icon name="circle-slash" size={16} color="tertiaryLabel" />;

/** The runner whose repository workflows join the list of the workflow step. */
function WorkflowSourceField({
  source,
  disabled,
}: {
  source: NonNullable<EditorController["workflowSource"]>;
  disabled: boolean;
}): ReactElement {
  const chosen = source.options.find(({ runner }) => runner.runnerId === source.runnerId);
  return (
    <FormField label="Repository workflows" note={source.issues}>
      <MenuSelect
        title="Repository workflows"
        placeholder="None"
        leading={chosen ? <RunnerIcon status={chosen.runner.status} size={16} /> : NO_RUNNER_MARK}
        disabled={disabled}
        selected={source.runnerId ?? NO_RUNNER}
        onSelect={(value) => source.select(value === NO_RUNNER ? null : value)}
        choices={[
          { value: NO_RUNNER, label: "None", leading: NO_RUNNER_MARK },
          ...source.options.map(({ runner, problem, disabled: unavailable }) => ({
            value: runner.runnerId,
            label: problem ? `${runner.displayName} · ${problem}` : runner.displayName,
            leading: <RunnerIcon status={runner.status} size={16} />,
            disabled: unavailable,
          })),
        ]}
      />
    </FormField>
  );
}

/** The steps of a new task, its workspace, and why repository workflows are missing. */
function CreateIntro({ controller }: { controller: EditorController }): ReactElement {
  return (
    <>
      <ComposerStepper
        steps={controller.steps}
        step={controller.step}
        disabled={controller.isFormDisabled}
        onStepChange={controller.setStep}
      />
      {/* The field stays usable while the workflow of the workspace fails to load. */}
      {controller.workspacePicker ? (
        <TaskWorkspaceField picker={controller.workspacePicker} />
      ) : null}
      {controller.workflowSourceError ? (
        <Text variant="footnote" tone="secondary">
          {`Repository workflows are unavailable. ${controller.workflowSourceError}`}
        </Text>
      ) : null}
    </>
  );
}

/** The text under the title of Edit Task, then its sections. */
function EditIntro({
  controller,
  taskId,
}: {
  controller: EditorController;
  taskId: string | null;
}): ReactElement {
  return (
    <>
      <Text variant="callout" tone="tertiary">
        {`Edit the details and documents of ${taskId ?? "this task"}.`}
      </Text>
      {controller.taskWorkflow ? (
        <EditSectionSwitcher
          section={controller.editSection}
          taskWorkflow={controller.taskWorkflow}
          dirtyDocuments={controller.dirtyDocuments}
          disabled={controller.isFormDisabled}
          onChange={controller.requestSectionChange}
        />
      ) : null}
    </>
  );
}

/** The type and workflow steps of a new task, the open document, or the task fields. */
function EditorContent({
  controller,
  imageContext,
  images,
}: {
  controller: EditorController;
  imageContext: ReturnType<typeof taskImageContext>;
  images: ReturnType<typeof useDescriptionImages>;
}): ReactElement | null {
  const { activeDocumentSection, activeDocument, setStep } = controller;
  const issueType = controller.selectedCreateIssueType;
  const continueToDetails = useCallback(() => setStep("details"), [setStep]);
  if (controller.isTypeStepVisible || issueType === null) {
    return (
      <IssueTypeGrid
        choices={controller.typeStepChoices}
        selected={issueType}
        disabled={controller.isFormDisabled}
        onSelect={controller.selectCreateIssueType}
      />
    );
  }
  if (controller.isWorkflowStepVisible) {
    return (
      <>
        {controller.workflowSource ? (
          <WorkflowSourceField
            source={controller.workflowSource}
            disabled={controller.isFormDisabled}
          />
        ) : null}
        <WorkflowPicker
          workflows={controller.workflowsForType}
          defaultWorkflowId={controller.defaultWorkflowId}
          issueType={issueType}
          selectedWorkflowId={controller.taskWorkflow?.reference.id}
          disabled={controller.isFormDisabled}
          onSelect={controller.selectWorkflow}
          onContinue={continueToDetails}
        />
      </>
    );
  }
  if (controller.editSection === "details") {
    return <TaskFields controller={controller} imageContext={imageContext} images={images} />;
  }
  if (!activeDocumentSection || !activeDocument) return null;
  return (
    <DocumentSection
      controller={controller}
      section={activeDocumentSection}
      document={activeDocument}
    />
  );
}

/** The Spec Document or the Implementation Plan in its Markdown editor. */
function DocumentSection({
  controller,
  section,
  document,
}: {
  controller: EditorController;
  section: NonNullable<EditorController["activeDocumentSection"]>;
  document: NonNullable<EditorController["activeDocument"]>;
}): ReactElement | null {
  const artifact = controller.taskWorkflow?.definition.artifacts.find(({ id }) => id === section);
  if (!artifact) return null;
  return (
    <DocumentEditor
      key={section}
      title={artifact.label}
      subtitle={`Edit the ${artifact.label.toLowerCase()} for this task.`}
      placeholder={
        controller.taskWorkflow ? workflowDocumentPlaceholder(section, controller.taskWorkflow) : ""
      }
      markdown={controller.activeDraft}
      view={controller.views[section] === "preview" ? "preview" : "write"}
      onViewChange={(view) => controller.setDocumentView(section, view)}
      updatedAt={document.updatedAt}
      isLoading={document.isLoading}
      editable={!controller.isFormDisabled && document.loaded}
      error={document.error}
      hasUnsavedChanges={controller.isActiveDocumentDirty}
      onMarkdownChange={(markdown) => controller.updateDocumentDraft(section, markdown)}
      onRevert={controller.discardCurrentDocumentDraft}
      onRetryLoad={() => void controller.loadDocumentSection(section, true)}
    />
  );
}

/**
 * The task fields: type, title, priority, AI Review, description with images, and labels. Each
 * field renders only when its own value changes, so a tap on a priority or on AI Review does not
 * render the description and the labels again.
 */
function TaskFields({
  controller,
  imageContext,
  images,
}: {
  controller: EditorController;
  imageContext: ReturnType<typeof taskImageContext>;
  images: ReturnType<typeof useDescriptionImages>;
}): ReactElement {
  const { state, updateState, isFormDisabled } = controller;
  const editable = !isFormDisabled;
  const changeTitle = useCallback((title: string) => updateState({ title }), [updateState]);
  const changePriority = useCallback(
    (priority: number) => updateState({ priority }),
    [updateState],
  );
  const changeRemoveWorktreeOnClose = useCallback(
    (removeWorktreeOnClose: boolean | null) => updateState({ removeWorktreeOnClose }),
    [updateState],
  );
  const changeDescription = useCallback(
    (description: string) => updateState({ description }),
    [updateState],
  );
  const changeLabels = useCallback((labels: string[]) => updateState({ labels }), [updateState]);
  const workflow = controller.workflowSummary;
  return (
    <>
      <IssueTypeField
        issueType={state.issueType}
        choices={controller.issueTypeChoices}
        workflow={workflow}
        disabled={isFormDisabled}
        action={controller.issueTypeAction}
      />
      <TitleField value={state.title} editable={editable} onChange={changeTitle} />
      <PriorityField value={state.priority} editable={editable} onChange={changePriority} />
      <RemoveWorktreeOnCloseField
        value={state.removeWorktreeOnClose}
        editable={editable}
        onChange={changeRemoveWorktreeOnClose}
      />
      <DescriptionField
        value={state.description}
        editable={editable}
        onChange={changeDescription}
        imageContext={imageContext}
        stagedImages={controller.descriptionAssetPreviews}
        uploads={controller.descriptionAssetUploads}
        images={images}
      />
      <FormField label="Labels" error={controller.labelsError}>
        <MemoLabelsField
          labels={state.labels}
          knownLabels={controller.knownLabels}
          editable={editable}
          onChange={changeLabels}
        />
      </FormField>
    </>
  );
}

const MemoLabelsField = memo(LabelsField);

const IssueTypeField = memo(function IssueTypeField({
  issueType,
  choices,
  workflow,
  disabled,
  action,
}: {
  issueType: EditorController["state"]["issueType"];
  choices: EditorController["issueTypeChoices"];
  workflow: TaskWorkflowSummary | undefined;
  disabled: boolean;
  action: EditorController["issueTypeAction"];
}): ReactElement {
  const choice = choices.find(({ value }) => value === issueType);
  if (!choice)
    return (
      <Text variant="footnote" tone="secondary">
        Select an issue type from the task workflow.
      </Text>
    );
  return (
    <FormField label={workflow ? "Type and workflow" : "Issue Type"} required>
      <IssueTypeSummary choice={choice} workflow={workflow} disabled={disabled} action={action} />
    </FormField>
  );
});

const TitleField = memo(function TitleField({
  value,
  editable,
  onChange,
}: {
  value: string;
  editable: boolean;
  onChange: (title: string) => void;
}): ReactElement {
  return (
    <FormField label="Title" required>
      <FieldInput
        value={value}
        onChangeText={onChange}
        editable={editable}
        placeholder="Short task title"
        accessibilityLabel="Title"
        accessibilityHint="What needs to happen."
        multiline
        scrollEnabled={false}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
      />
    </FormField>
  );
});

const PriorityField = memo(function PriorityField({
  value,
  editable,
  onChange,
}: {
  value: number;
  editable: boolean;
  onChange: (priority: number) => void;
}): ReactElement {
  const priority = PRIORITY_OPTIONS.find((option) => option.value === value);
  return (
    <FormField
      label="Priority"
      required
      note={priority ? `${priority.label} · ${priority.hint} priority.` : null}
    >
      <SegmentedControl
        label="Priority"
        options={PRIORITY_CHOICES}
        value={String(value)}
        onChange={(next) => onChange(Number(next))}
        disabled={!editable}
      />
    </FormField>
  );
});

const RemoveWorktreeOnCloseField = memo(function RemoveWorktreeOnCloseField({
  value,
  editable,
  onChange,
}: {
  value: boolean | null;
  editable: boolean;
  onChange: (removeWorktreeOnClose: boolean | null) => void;
}): ReactElement {
  const choices = removeWorktreeOnCloseChoices(useGlobalRemoveWorktreeOnClose().data);
  // A segment is narrow on a phone, so the note names the global setting.
  const segments = choices.map(({ key, label }) => ({
    value: key,
    label: key === "default" ? "Default" : label,
  }));
  const selected = choices.find((choice) => choice.value === value);
  const note =
    selected && value === null
      ? `${selected.label}. ${selected.description}`
      : selected?.description;
  return (
    <FormField label={REMOVE_WORKTREE_ON_CLOSE_LABEL} note={note}>
      <SegmentedControl
        label={REMOVE_WORKTREE_ON_CLOSE_LABEL}
        options={segments}
        value={removeWorktreeOnCloseChoiceKey(value)}
        onChange={(key) => {
          const choice = choices.find((entry) => entry.key === key);
          if (choice) onChange(choice.value);
        }}
        disabled={!editable}
      />
    </FormField>
  );
});

const DescriptionField = memo(function DescriptionField({
  value,
  editable,
  onChange,
  imageContext,
  stagedImages,
  uploads,
  images,
}: {
  value: string;
  editable: boolean;
  onChange: (description: string) => void;
  imageContext: ReturnType<typeof taskImageContext>;
  stagedImages: EditorController["descriptionAssetPreviews"];
  uploads: EditorController["descriptionAssetUploads"];
  images: ReturnType<typeof useDescriptionImages>;
}): ReactElement {
  const { addImages, onCursorChange, pickError } = images;
  const toolbar = useMemo(
    () => (
      <>
        <ToolbarButton
          label="Photo library"
          icon="image-plus"
          command
          disabled={!editable}
          onPress={() => void addImages("library")}
        />
        <ToolbarButton
          label="Files"
          icon="paperclip"
          command
          disabled={!editable}
          onPress={() => void addImages("files")}
        />
      </>
    ),
    [addImages, editable],
  );
  const footer = useMemo(
    () => <DescriptionUploads uploads={uploads} pickError={pickError} />,
    [pickError, uploads],
  );
  return (
    <MarkdownEditorField
      label="Description"
      value={value}
      onChange={onChange}
      editable={editable}
      placeholder="Describe the task in Markdown"
      imageContext={imageContext}
      stagedImages={stagedImages}
      emptyPreview="Nothing to preview yet."
      onCursorChange={onCursorChange}
      toolbar={toolbar}
      footer={footer}
    />
  );
});

/** The image uploads of the description and the last pick failure. */
function DescriptionUploads({
  uploads,
  pickError,
}: {
  uploads: EditorController["descriptionAssetUploads"];
  pickError: string | null;
}): ReactElement | null {
  if (uploads.length === 0 && !pickError) return null;
  return (
    <View style={styles.uploads} accessibilityLabel="Description image uploads">
      {uploads.map((upload) =>
        upload.status === "uploading" ? (
          <UploadStatus key={upload.id} text={`Uploading ${upload.fileName}…`} />
        ) : (
          <UploadStatus
            key={upload.id}
            failed
            text={`${upload.fileName}: ${upload.error ?? "Upload failed."}`}
          />
        ),
      )}
      {pickError ? <UploadStatus failed text={pickError} /> : null}
    </View>
  );
}

/** One line of the image uploads. Screen readers read each new line and each change. */
function UploadStatus({ text, failed = false }: { text: string; failed?: boolean }): ReactElement {
  useAnnounce(text);
  return failed ? (
    <Text variant="footnote" accessibilityLiveRegion="polite" style={styles.uploadError}>
      {text}
    </Text>
  ) : (
    <Text variant="footnote" tone="tertiary" accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    gap: theme.space.lg,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.md,
  },
  body: { gap: theme.space.lg },
  disabled: { opacity: 0.55 },
  uploads: { gap: 2 },
  uploadError: { color: theme.desktop.destructiveMuted },
}));
