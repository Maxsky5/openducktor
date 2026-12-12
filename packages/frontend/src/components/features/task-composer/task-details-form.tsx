import type { TaskAssetStageResult } from "@openducktor/contracts";
import { ListTodo, Workflow } from "lucide-react";
import type { ReactElement } from "react";
import { issueTypeOptions } from "@/components/features/task-composer/constants";
import {
  REMOVE_WORKTREE_ON_CLOSE_LABEL,
  removeWorktreeOnCloseChoiceKey,
  removeWorktreeOnCloseChoices,
} from "@openducktor/frontend-core/tasks/create/task-composer-options";
import TaskDescriptionEditor from "@/components/features/task-description-editor/task-description-editor";
import type { IssueImageContext } from "@/components/features/issue-source/github-issue-image";
import type { TaskDescriptionAssetUpload } from "@openducktor/frontend-core/tasks/description/use-task-description-asset-draft";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TagSelector } from "@/components/ui/tag-selector";
import { cn } from "@/lib/utils";
import { RepositoryWorkflowBadge } from "@/features/workflows/repository-workflow-badge";
import { useGlobalRemoveWorktreeOnClose } from "@openducktor/frontend-core/queries/use-global-remove-worktree-on-close";
import type {
  ComposerMode,
  ComposerState,
} from "@openducktor/frontend-core/tasks/create/task-composer-types";

type TaskDetailsFormProps = {
  issueTypeChoices: Parameters<typeof issueTypeOptions>[0];
  /** The workflow that the user picked for a new task, or undefined when there was no choice. */
  workflow?: { readonly label: string; readonly fromRepository: boolean } | undefined;
  mode: ComposerMode;
  /** True when the form can change the issue type of the task. */
  canChangeIssueType?: boolean;
  disabled: boolean;
  state: ComposerState;
  priorityOptions: ComboboxOption[];
  knownLabels: string[];
  /** Why the label suggestions could not load. */
  labelsError?: string | null;
  onStateChange: (patch: Partial<ComposerState>) => void;
  onRequestTypeChange: () => void;
  workspaceId: string | null;
  taskId: string | null;
  issueImageContext?: IssueImageContext | undefined;
  onDescriptionImageUpload(file: File): Promise<TaskAssetStageResult>;
  descriptionAssetUploads: TaskDescriptionAssetUpload[];
  descriptionAssetPreviews: ReadonlyMap<string, string>;
};

export function TaskDetailsForm({
  issueTypeChoices,
  workflow,
  mode,
  canChangeIssueType = mode === "create",
  disabled,
  state,
  priorityOptions,
  knownLabels,
  labelsError = null,
  onStateChange,
  onRequestTypeChange,
  workspaceId,
  taskId,
  issueImageContext,
  onDescriptionImageUpload,
  descriptionAssetUploads,
  descriptionAssetPreviews,
}: TaskDetailsFormProps): ReactElement {
  const options = issueTypeOptions(issueTypeChoices);
  const selectedType = options.find((option) => option.value === state.issueType);
  const SelectedIcon = selectedType?.icon ?? ListTodo;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-2">
        <Label id={ISSUE_TYPE_LABEL_ID}>{workflow ? "Type and workflow *" : "Issue type *"}</Label>
        <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              className={cn(
                "inline-flex size-9 shrink-0 items-center justify-center rounded-lg",
                selectedType?.iconClass ?? "bg-muted text-foreground",
              )}
            >
              <SelectedIcon className="size-4" />
            </span>
            <div className="space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground">
                {selectedType?.label ?? state.issueType}
                {workflow ? (
                  <span className="inline-flex h-5 items-center gap-1 rounded-full border border-border bg-muted/50 px-2 text-xs font-medium text-muted-foreground dark:border-violet-800/(--chip-edge) dark:bg-violet-500/(--chip-fill) dark:text-violet-200">
                    <Workflow aria-hidden="true" className="size-3 dark:text-violet-300" />
                    {workflow.label}
                  </span>
                ) : null}
                {workflow?.fromRepository ? <RepositoryWorkflowBadge /> : null}
              </p>
              <p className="text-xs text-muted-foreground">
                {selectedType?.guidance ?? selectedType?.description ?? ""}
              </p>
            </div>
          </div>
          <IssueTypeAction
            mode={mode}
            canChangeIssueType={canChangeIssueType}
            options={options}
            value={state.issueType}
            disabled={disabled}
            onRequestTypeChange={onRequestTypeChange}
            onChange={(issueType) => onStateChange({ issueType })}
          />
        </div>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="task-title">Title *</Label>
        <Input
          id="task-title"
          placeholder="Short task title"
          value={state.title}
          onChange={(event) => onStateChange({ title: event.currentTarget.value })}
        />
      </div>

      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="grid gap-2">
          <Label id="task-priority-label">Priority *</Label>
          <Combobox
            triggerAriaLabelledBy="task-priority-label"
            value={String(state.priority)}
            options={priorityOptions}
            searchPlaceholder="Search priority…"
            onValueChange={(nextValue) => {
              const parsed = Number(nextValue);
              if (!Number.isNaN(parsed)) {
                onStateChange({ priority: parsed });
              }
            }}
          />
        </div>
        <RemoveWorktreeOnCloseField
          value={state.removeWorktreeOnClose}
          onChange={(removeWorktreeOnClose) => onStateChange({ removeWorktreeOnClose })}
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="task-description">Description</Label>
        <TaskDescriptionEditor
          key={`${workspaceId ?? "no-workspace"}:${taskId ?? "new-task"}`}
          disabled={disabled}
          markdown={state.description}
          workspaceId={workspaceId}
          taskId={taskId}
          issueImageContext={issueImageContext}
          onUpload={onDescriptionImageUpload}
          uploads={descriptionAssetUploads}
          previews={descriptionAssetPreviews}
          onChange={(description) => onStateChange({ description })}
        />
      </div>

      <div className="grid gap-2">
        <Label>Labels</Label>
        <TagSelector
          value={state.labels}
          suggestions={knownLabels}
          onChange={(nextLabels) => onStateChange({ labels: nextLabels })}
        />
        {labelsError ? (
          <p role="alert" className="text-xs text-destructive">
            {labelsError}
          </p>
        ) : null}
      </div>
    </div>
  );
}

const ISSUE_TYPE_LABEL_ID = "task-issue-type-label";
const REMOVE_WORKTREE_ON_CLOSE_LABEL_ID = "task-remove-worktree-on-close-label";

function IssueTypeAction({
  mode,
  canChangeIssueType,
  options,
  value,
  disabled,
  onRequestTypeChange,
  onChange,
}: {
  mode: ComposerMode;
  canChangeIssueType: boolean;
  options: ReturnType<typeof issueTypeOptions>;
  value: ComposerState["issueType"];
  disabled: boolean;
  onRequestTypeChange: () => void;
  onChange: (issueType: ComposerState["issueType"]) => void;
}): ReactElement | null {
  if (mode === "create") {
    return (
      <Button type="button" size="sm" variant="outline" onClick={onRequestTypeChange}>
        Change
      </Button>
    );
  }
  if (!canChangeIssueType || options.length < 2) return null;
  return (
    <Combobox
      value={value}
      options={options.map((option) => {
        const OptionIcon = option.icon;
        return {
          value: option.value,
          label: option.label,
          description: option.description,
          icon: (
            <span
              className={cn(
                "inline-flex size-6 items-center justify-center rounded-md",
                option.iconClass,
              )}
            >
              <OptionIcon className="size-3.5" aria-hidden="true" />
            </span>
          ),
        };
      })}
      searchable={false}
      wrapOptionLabels
      popoverAlign="end"
      className="w-72"
      triggerAriaLabelledBy={ISSUE_TYPE_LABEL_ID}
      disabled={disabled}
      onValueChange={(nextValue) => {
        const option = options.find((entry) => entry.value === nextValue);
        if (option) onChange(option.value);
      }}
      trigger={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label="Change issue type"
        >
          Change
        </Button>
      }
    />
  );
}

function RemoveWorktreeOnCloseField({
  value,
  onChange,
}: {
  value: boolean | null;
  onChange: (value: boolean | null) => void;
}): ReactElement {
  const choices = removeWorktreeOnCloseChoices(useGlobalRemoveWorktreeOnClose().data);
  return (
    <div className="grid gap-2">
      <Label id={REMOVE_WORKTREE_ON_CLOSE_LABEL_ID}>{REMOVE_WORKTREE_ON_CLOSE_LABEL}</Label>
      <Combobox
        value={removeWorktreeOnCloseChoiceKey(value)}
        options={choices.map(({ key, label, description }) => ({ value: key, label, description }))}
        searchable={false}
        triggerAriaLabelledBy={REMOVE_WORKTREE_ON_CLOSE_LABEL_ID}
        onValueChange={(key) => {
          const choice = choices.find((entry) => entry.key === key);
          if (choice) onChange(choice.value);
        }}
      />
    </div>
  );
}
