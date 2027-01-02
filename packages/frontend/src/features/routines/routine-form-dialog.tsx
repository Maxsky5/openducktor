import {
  type Routine,
  ROUTINE_MAX_SESSIONS_TO_KEEP,
  ROUTINE_WORK_LOCATION_LABELS,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import {
  targetBranchFromSelection,
  targetBranchSelectionValueOrEmpty,
} from "@openducktor/frontend-core/lib/target-branch";
import type {
  RoutineFormErrors,
  RoutineFormField,
} from "@openducktor/frontend-core/routines/routine-form-model";
import { firstRoutineFormError } from "@openducktor/frontend-core/routines/routine-form-model";
import {
  type RoutineFormModel,
  useRoutineForm,
} from "@openducktor/frontend-core/routines/use-routine-form";
import { fixedRunner } from "@openducktor/frontend-core/queries/runners";
import { NO_CUSTOM_AGENT_ROLE } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-role-choices";
import { CalendarClock, Folder, GitBranch, Loader2, Save } from "lucide-react";
import { type ReactElement, useId } from "react";
import { ModelPicker } from "@/components/features/agents/model-picker";
import { BranchSelector } from "@/components/features/repository/branch-selector";
import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { WorkspacePicker } from "@/components/features/workspace-picker/workspace-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { useCreateModelPickerProps } from "@/pages/workspace-sessions/use-workspace-session-model-picker";
import { WorkspaceSessionWorkLocationField } from "@/pages/workspace-sessions/workspace-session-work-location-field";
import { RoutineFieldError } from "./routine-field";
import { routineFieldProps } from "./routine-field-props";
import { RoutinePromptField } from "./routine-prompt-field";
import { RoutineScheduleField } from "./routine-schedule-field";

const WORK_LOCATIONS = [
  {
    value: "new_worktree",
    label: ROUTINE_WORK_LOCATION_LABELS.new_worktree,
    description: "Each run gets a new worktree and a new branch.",
    icon: GitBranch,
  },
  {
    value: "current_checkout",
    label: ROUTINE_WORK_LOCATION_LABELS.current_checkout,
    description: "Each run works directly in the repository.",
    icon: Folder,
  },
] as const;

/** The element that takes the focus for a field with an error. */
const focusIdOf = (id: string, field: RoutineFormField): string => {
  switch (field) {
    case "schedule.localDateTime":
      return `${id}-date`;
    case "schedule.minute":
    case "schedule.time":
    case "schedule.days":
    case "schedule.expression":
      return `${id}-${field.slice("schedule.".length)}`;
    default:
      return `${id}-${field}`;
  }
};

type FormPartProps = { id: string; form: RoutineFormModel };

/** The workspace and the runner, which together select the checkout of the runs. */
function CheckoutSection({
  id,
  form,
  workspaces,
}: FormPartProps & { workspaces: readonly WorkspaceRecord[] }): ReactElement | null {
  const { runner, values, errors, change, changeWorkspace } = form;
  const showsWorkspace = workspaces.length > 1;
  const showsRunner = runner.showRunner || errors.runnerId !== undefined;
  if (!showsWorkspace && !showsRunner) return null;
  const isFixed = fixedRunner(runner) !== undefined;
  return (
    <div className={cn("grid gap-x-3 gap-y-4", showsWorkspace && showsRunner && "sm:grid-cols-2")}>
      {showsWorkspace ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-sm font-medium">Workspace</span>
          <WorkspacePicker
            workspaces={workspaces}
            value={values.workspaceId}
            // A saved Routine keeps its workspace.
            disabled={changeWorkspace === null}
            onValueChange={(workspaceId) => changeWorkspace?.(workspaceId)}
            label="Workspace"
            variant="field"
          />
        </div>
      ) : null}
      {showsRunner ? (
        <div
          id={`${id}-runnerId`}
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-1.5 outline-none"
        >
          {/* A workspace with one runner has no choice, so the picker shows only the runner. */}
          {isFixed ? <span className="text-sm font-medium">Runner</span> : null}
          <RunnerPicker
            choice={runner}
            className={cn(isFixed && "h-9 text-sm text-foreground")}
            onSelect={(runnerId) => change({ runnerId })}
          />
          <RoutineFieldError id={`${id}-runnerId`} message={errors.runnerId} />
        </div>
      ) : null}
    </div>
  );
}

function ModelSection({ id, form }: FormPartProps): ReactElement {
  const { model, runner, errors } = form;
  const picker = useCreateModelPickerProps(model, runner.reason);
  const problem = errors.model ?? model.disabledReason ?? model.runtimeBlockedReason;
  return (
    <div id={`${id}-model`} tabIndex={-1} className="flex flex-col gap-1.5 outline-none">
      <p className="text-sm font-medium">Runtime and model</p>
      <ModelPicker
        {...picker.modelPicker}
        triggerVariant="form"
        options={{
          effort: {
            options: picker.variantOptions,
            value: picker.selection?.variant,
            onSelect: picker.handleSelectVariant,
          },
          profile: {
            options: picker.agentProfileOptions,
            value: picker.selection?.profileId,
            onSelect: picker.handleSelectAgentProfile,
          },
          speed: { control: picker.speed },
        }}
        isLoading={form.isModelLoading}
        triggerClassName="w-full justify-between"
      />
      <RoutineFieldError id={`${id}-model`} message={problem} />
    </div>
  );
}

function PlaceSection({ id, form }: FormPartProps): ReactElement {
  const { values, errors, change, branches, roles, targetBranch } = form;
  return (
    <div className="flex flex-col gap-4">
      <WorkspaceSessionWorkLocationField
        value={values.workLocation}
        options={WORK_LOCATIONS}
        onValueChange={(workLocation) => change({ workLocation })}
      />
      <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
        <div
          id={`${id}-targetBranch`}
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-1.5 outline-none"
        >
          <span id={`${id}-branch-label`} className="text-sm font-medium">
            Target branch
          </span>
          <BranchSelector
            triggerAriaLabelledBy={`${id}-branch-label`}
            value={targetBranchSelectionValueOrEmpty(targetBranch)}
            options={branches.choices}
            placeholder={branches.isLoading ? <Skeleton className="h-4 w-28" /> : "Select a branch"}
            onValueChange={(selection) =>
              change({ targetBranch: targetBranchFromSelection(selection) })
            }
          />
          <RoutineFieldError id={`${id}-targetBranch`} message={errors.targetBranch} />
        </div>
        <div
          id={`${id}-customAgentRoleId`}
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-1.5 outline-none"
        >
          <span id={`${id}-role-label`} className="text-sm font-medium">
            Custom role
          </span>
          <Combobox
            triggerAriaLabelledBy={`${id}-role-label`}
            value={values.customAgentRoleId ?? NO_CUSTOM_AGENT_ROLE}
            options={roles.choices ?? [{ value: NO_CUSTOM_AGENT_ROLE, label: "No role" }]}
            disabled={roles.isPending}
            triggerClassName="h-9 w-full"
            onValueChange={(roleId) =>
              change({ customAgentRoleId: roleId === NO_CUSTOM_AGENT_ROLE ? null : roleId })
            }
          />
          <RoutineFieldError id={`${id}-customAgentRoleId`} message={errors.customAgentRoleId} />
        </div>
      </div>
    </div>
  );
}

function SessionsToKeepField({ id, form }: FormPartProps): ReactElement {
  const { values, errors, change } = form;
  const fieldId = `${id}-sessionsToKeep`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={fieldId}>Sessions to keep</Label>
      <div className="flex items-center gap-4">
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={ROUTINE_MAX_SESSIONS_TO_KEEP}
          value={values.keepsAllSessions ? "" : values.sessionsToKeep}
          disabled={values.keepsAllSessions}
          onChange={(event) => change({ sessionsToKeep: event.target.value })}
          {...routineFieldProps(fieldId, errors.sessionsToKeep, "w-24")}
        />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={values.keepsAllSessions}
            onCheckedChange={(checked) => change({ keepsAllSessions: checked === true })}
          />
          All
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        After each run, OpenDucktor archives the older sessions of this Routine and removes their
        worktrees, with the files that Git ignores. It keeps a worktree with work that is not pushed
        or merged.
      </p>
      <RoutineFieldError id={fieldId} message={errors.sessionsToKeep} />
    </div>
  );
}

const descriptionOf = (routine: Routine | null, resumeErrors: RoutineFormErrors | null): string => {
  if (resumeErrors?.runnerId)
    return "The runner of this Routine was removed. Check the new runner, then save.";
  if (resumeErrors) return "Change the field with the message, then save to resume the Routine.";
  return routine
    ? "Changes apply to later runs. Sessions that already started do not change."
    : "Each run starts a new session with this prompt.";
};

/** The form of a new Routine, or of the settings of a saved one. */
export function RoutineFormDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  workspaces,
  workspaceId,
  routine,
  resumeErrors,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  workspaces: readonly WorkspaceRecord[];
  workspaceId: string;
  /** Null creates a Routine. */
  routine: Routine | null;
  /** What the resume of the Routine needs first. The save then resumes it. */
  resumeErrors: RoutineFormErrors | null;
  onSaved: (routine: Routine) => void;
}): ReactElement {
  const id = useId();
  const form = useRoutineForm({
    workspaces,
    routine,
    workspaceId,
    resumeErrors,
    onSaved: (saved) => {
      onSaved(saved);
      onOpenChange(false);
    },
  });
  const { values, errors, change, isSaving, saveError, readError } = form;
  const focusField = (field: RoutineFormField) =>
    document.getElementById(focusIdOf(id, field))?.focus();
  const submit = () => {
    const first = firstRoutineFormError(form.submit() ?? {});
    if (first) focusField(first);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !isSaving && onOpenChange(next)}>
      <DialogContent
        className="flex max-h-[min(56rem,calc(100dvh-2rem))] flex-col p-0 sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          // A new Routine starts with its name, and a resume with the field that stopped it.
          const field = routine ? resumeErrors && firstRoutineFormError(resumeErrors) : "name";
          if (!field) return focusDialogContent(event);
          event.preventDefault();
          focusField(field);
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          // Escape first closes the reference menu of the prompt.
          const inMenu =
            event.target instanceof Element &&
            event.target.closest('[data-composer-editor][aria-expanded="true"]');
          if (inMenu) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border px-6 pt-6 pb-4 pr-14">
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 text-muted-foreground" aria-hidden="true" />
            {routine ? "Edit Routine" : "New Routine"}
          </DialogTitle>
          <DialogDescription>{descriptionOf(routine, resumeErrors)}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!isSaving) submit();
          }}
        >
          <DialogBody bleed className="mx-0 py-5">
            <fieldset disabled={isSaving} className="flex min-w-0 flex-col gap-6">
              <CheckoutSection id={id} form={form} workspaces={workspaces} />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                  value={values.name}
                  placeholder="Morning review"
                  autoComplete="off"
                  onChange={(event) => change({ name: event.target.value })}
                  {...routineFieldProps(`${id}-name`, errors.name)}
                />
                <RoutineFieldError id={`${id}-name`} message={errors.name} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-prompt`}>Prompt</Label>
                <RoutinePromptField
                  id={`${id}-prompt`}
                  draft={values.prompt}
                  promptInput={form.promptInput}
                  mentionScope={form.mentionScope}
                  error={errors.prompt}
                  disabled={isSaving}
                  onChange={(prompt) => change({ prompt })}
                />
                <RoutineFieldError id={`${id}-prompt`} message={errors.prompt} />
              </div>
              <RoutineScheduleField
                id={id}
                draft={values.schedule}
                errors={errors}
                schedule={form.schedule}
                onChange={(patch) => change({ schedule: { ...values.schedule, ...patch } })}
              />
              <ModelSection id={id} form={form} />
              <PlaceSection id={id} form={form} />
              <SessionsToKeepField id={id} form={form} />
            </fieldset>
          </DialogBody>
          <DialogFooter className="mt-0 flex-row items-center gap-2 border-t border-border px-6 py-4">
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <p
              role="alert"
              className="min-w-0 flex-1 text-right text-sm text-destructive wrap-anywhere"
            >
              {saveError ??
                (readError ? `Some choices could not load. ${readError.message}` : null)}
            </p>
            {readError && !saveError ? (
              <Button type="button" variant="outline" onClick={form.retryReads}>
                Retry
              </Button>
            ) : null}
            <Button type="submit" disabled={isSaving} aria-busy={isSaving}>
              {isSaving ? (
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              ) : (
                <Save data-icon="inline-start" aria-hidden="true" />
              )}
              {routine ? (resumeErrors ? "Save and resume" : "Save changes") : "Create Routine"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
