import type {
  WorkflowIssueTypeId as IssueType,
  ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import { toComposerState } from "./task-composer-options";
import type { ComposerState, ComposerStep, EditTaskSection } from "./task-composer-types";
import type {
  RetainedCreateChoice,
  RetainedTaskWorkspace,
  TaskCreateModalError,
  TaskSaveFailure,
} from "./task-editor-drafts";
import type { TaskDocumentSection } from "./use-task-document-editor-state";

// The state of the New task and Edit task form, and its reducer.

export type DocumentSection = TaskDocumentSection;

export type PendingDiscardIntent =
  | { type: "close-modal" }
  | { type: "switch-section"; next: EditTaskSection };

export type TaskCreateModalState = {
  step: ComposerStep;
  editSection: EditTaskSection;
  composer: ComposerState;
  selectedCreateIssueType: IssueType | null;
  /** The workflow that a new task uses. Null selects the default workflow of the repository. */
  selectedWorkflowId: string | null;
  /** The checkout that the user chose for repository workflows, or null without a choice. */
  workflowRunnerId: string | null;
  /** A check of the form that blocked the save. */
  error: TaskCreateModalError | null;
  documentError: TaskCreateModalError | null;
  isSavingDocument: DocumentSection | null;
  pendingDiscardIntent: PendingDiscardIntent | null;
  /** The failed background save that the form shows. A change that clears `error` clears it. */
  saveFailure: TaskSaveFailure | null;
  /** The workspace that the user picked for a new task, or null for its destination. */
  workspacePick: RetainedTaskWorkspace | null;
};

export type TaskCreateModalAction =
  | {
      type: "resetForOpenTask";
      task: TaskCard | null;
      initialTitle: string;
      initialEditSection: EditTaskSection;
      initialWorkflowId: string | null;
      composer?: ComposerState;
      workspacePick: RetainedTaskWorkspace | null;
      /** The failure of the last background save of the retained draft. */
      failure: TaskSaveFailure | null;
      /** The step and choice of a retained New task draft. */
      createChoice: RetainedCreateChoice | null;
    }
  | { type: "externalTaskApplied"; composer: ComposerState; preserveFailure?: boolean }
  | { type: "composerPatched"; patch: Partial<ComposerState> }
  | {
      type: "issueTypeSelected";
      issueType: IssueType;
      /** The workflow that takes the type, or null for the default one. */
      workflowId: string | null;
      /** The workflow step when several workflows take the type, else the details. */
      next: ComposerStep;
    }
  | {
      type: "workflowRunnerSelected";
      runnerId: string | null;
      /** The workflow that the runner still offers, or null for the default one. */
      workflowId: string | null;
    }
  | { type: "workflowSelected"; workflowId: string }
  | {
      type: "createWorkspaceChanged";
      workspace: RetainedTaskWorkspace;
      /** True when the next workspace offers the chosen workflow and it takes the chosen type. */
      keepsChoice: boolean;
      /** The step after the switch when the choice stays; omitted to keep the current step. */
      nextStep?: ComposerStep | undefined;
    }
  | { type: "stepChanged"; step: ComposerStep }
  | { type: "documentErrorCleared" }
  | { type: "discardIntentSet"; intent: PendingDiscardIntent }
  | { type: "sectionChanged"; section: EditTaskSection }
  | { type: "submitBlocked"; error: string }
  | { type: "documentSaveStarted"; section: DocumentSection }
  | { type: "documentSaveFailed"; error: TaskCreateModalError }
  | { type: "documentSaveFinished" }
  | { type: "discardIntentCleared" };

/** The composer that an editor starts from: the saved task, or a new task with its title. */
export const startComposer = (task: TaskCard | null, initialTitle: string): ComposerState =>
  task ? toComposerState(task) : { ...toComposerState(null), title: initialTitle };

export const initialTaskCreateModalState = (
  task: TaskCard | null,
  initialTitle = "",
  initialEditSection: EditTaskSection = "details",
  initialWorkflowId: string | null = null,
): TaskCreateModalState => ({
  step: task ? "details" : "type",
  editSection: task ? initialEditSection : "details",
  composer: startComposer(task, initialTitle),
  selectedCreateIssueType: task?.issueType ?? null,
  workflowRunnerId: null,
  selectedWorkflowId: task ? null : initialWorkflowId,
  error: null,
  documentError: null,
  isSavingDocument: null,
  pendingDiscardIntent: null,
  saveFailure: null,
  workspacePick: null,
});

export const areComposerStatesEqual = (left: ComposerState, right: ComposerState): boolean =>
  left.issueType === right.issueType &&
  left.removeWorktreeOnClose === right.removeWorktreeOnClose &&
  left.title === right.title &&
  left.priority === right.priority &&
  left.description === right.description &&
  left.labels.length === right.labels.length &&
  left.labels.every((label, index) => label === right.labels[index]);

export const EXTERNAL_DOCUMENT_CONFLICT_MESSAGE =
  "This document changed on the host while you were editing. Your edits are kept. Copy what you need, then close and reopen the task to load the latest version.";

export const taskCreateModalReducer = (
  state: TaskCreateModalState,
  action: TaskCreateModalAction,
): TaskCreateModalState => {
  switch (action.type) {
    case "resetForOpenTask": {
      const initial = initialTaskCreateModalState(
        action.task,
        action.initialTitle,
        action.initialEditSection,
        action.initialWorkflowId,
      );
      const next: TaskCreateModalState = {
        ...initial,
        composer: action.composer ?? startComposer(action.task, action.initialTitle),
        workspacePick: action.workspacePick,
        saveFailure: action.failure,
      };
      // A New task draft opens again on its step once it chose a type.
      if (action.createChoice) {
        next.step = action.createChoice.step;
        next.selectedCreateIssueType = action.createChoice.issueType;
        next.selectedWorkflowId = action.createChoice.workflowId;
        next.workflowRunnerId = action.createChoice.workflowRunnerId;
      }
      return next;
    }
    case "externalTaskApplied":
      return {
        ...state,
        composer: action.composer,
        selectedCreateIssueType: action.composer.issueType,
        error: action.preserveFailure ? state.error : null,
        saveFailure: action.preserveFailure ? state.saveFailure : null,
      };
    case "composerPatched":
      return { ...state, composer: { ...state.composer, ...action.patch } };
    case "issueTypeSelected":
      return {
        ...state,
        selectedCreateIssueType: action.issueType,
        selectedWorkflowId: action.workflowId,
        composer: { ...state.composer, issueType: action.issueType },
        step: action.next,
        error: null,
      };
    case "workflowRunnerSelected":
      return {
        ...state,
        workflowRunnerId: action.runnerId,
        selectedWorkflowId: action.workflowId,
        error: null,
        saveFailure: null,
      };
    case "workflowSelected":
      // The type comes first, and the picker offers only the workflows that take it.
      return { ...state, selectedWorkflowId: action.workflowId, error: null };
    case "stepChanged":
      return { ...state, step: action.step };
    // Each workspace enables its own workflows. When the next one does not offer the chosen
    // workflow for the chosen type, the user picks the type and the workflow again.
    case "createWorkspaceChanged":
      if (action.keepsChoice)
        return {
          ...state,
          workspacePick: action.workspace,
          workflowRunnerId: null,
          step: action.nextStep ?? state.step,
          error: null,
          saveFailure: null,
        };
      return {
        ...state,
        workspacePick: action.workspace,
        workflowRunnerId: null,
        step: "type",
        selectedCreateIssueType: null,
        selectedWorkflowId: null,
        error: null,
        saveFailure: null,
      };
    case "documentErrorCleared":
      return { ...state, documentError: null };
    case "discardIntentSet":
      return { ...state, pendingDiscardIntent: action.intent };
    case "sectionChanged":
      return { ...state, editSection: action.section, documentError: null };
    case "submitBlocked":
      return {
        ...state,
        error: { message: action.error, outcomeUnknown: false },
        saveFailure: null,
      };
    case "documentSaveStarted":
      return {
        ...state,
        error: null,
        documentError: null,
        saveFailure: null,
        isSavingDocument: action.section,
      };
    case "documentSaveFailed":
      return { ...state, documentError: action.error };
    case "documentSaveFinished":
      return { ...state, isSavingDocument: null };
    case "discardIntentCleared":
      return { ...state, pendingDiscardIntent: null };
  }
};
