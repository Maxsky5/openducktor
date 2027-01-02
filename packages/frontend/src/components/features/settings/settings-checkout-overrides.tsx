import {
  type RepoAction,
  type RepoSharedSettingsReview,
  type SharedSettingTarget,
  type SharedSettingValue,
  type WorkspaceRecord,
  withSharedSettingFileValue,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import { useSharedRepoSettingsWrites } from "@openducktor/frontend-core/queries/shared-repo-files";
import {
  checkoutSource,
  checkoutValuesMutationKey,
  keptActionEdits,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useRunnerOnlyActions,
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import {
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useSettingsDialogFocus } from "./use-settings-dialog-focus";
import { useSettingsEditor } from "./use-settings-editor";
import { RepositoryControl } from "@/components/features/repository/repository-control";
import {
  newSharedDraft,
  saveSharedDraft,
  type SharedDraft,
} from "./repository-sharing/shared-draft-save";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { SettingsDialogForm } from "./settings-dialog-form";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { createRepoAction } from "./repo-actions-draft";
import { RepoActionDialog } from "./settings-repo-action-dialog";
import { RepoActionSummary } from "./settings-repo-action-summary";
import { DefaultActionButton, RowButton } from "./settings-row-button";
import { SettingsWorkspaceEnvironment } from "./settings-workspace-environment";

type Props = {
  review: RepoSharedSettingsReview;
  disabled: boolean;
  /** True while a save runs. An edit waits for the end of the save. */
  saving: boolean;
  error: string | undefined;
  save: SaveOverride;
  /** Saves a value that the upgrade kept on this runner. Null when the file cannot take it. */
  share: ((target: SharedSettingTarget, value: SharedSettingValue) => void) | null;
  /** Undefined for the only runner in use, which needs no name in Repository settings. */
  runnerName: string | undefined;
  mutation: ReturnType<typeof useSaveWorkspaceSetting>;
  /**
   * The line over the values in Repository settings, in place of the title, the sources, Add action,
   * and the sharing of a list in the runner dialog. The page around the values has its own.
   */
  caption?: ReactNode;
};

/** Dims the values during a save. A save that ends at once does not flash, and the focus stays. */
const BUSY_CLASS = "transition-opacity aria-busy:opacity-50 aria-busy:delay-150";

/** The file wins over a kept value, so the kept value needs no change. */
function useShareKeptValue(review: RepoSharedSettingsReview) {
  const writes = useSharedRepoSettingsWrites();
  const { workspaceId, runnerId, settings } = review;
  const draft = newSharedDraft({ workspaceId, runnerId }, settings);
  const mutation = useSingleFlightMutation({
    mutationFn: (saved: SharedDraft) => saveSharedDraft(writes, saved),
  });
  const share: Props["share"] =
    draft &&
    ((target, value) =>
      mutation.mutate({
        ...draft,
        file: withSharedSettingFileValue(draft.file, workspaceId, target, value),
      }));
  return { ...mutation, share };
}

function ActionRow({
  review,
  action,
  isDefault,
  source,
  disabled,
  save,
  share,
  defaultUnknown,
  onSetDefault,
  onGiveToAllRunners,
  onEdit,
}: Pick<Props, "review" | "disabled" | "save" | "share"> & {
  action: RepoAction;
  /** True while it is unknown if the other runners have the action. */
  defaultUnknown: boolean;
  isDefault: boolean;
  source: string | undefined;
  onSetDefault: () => void;
  /** Null when no other runner needs the action, or each one has it. */
  onGiveToAllRunners: (() => void) | null;
  onEdit: (button: HTMLButtonElement) => void;
}) {
  const { id, name } = action;
  const overridden = review.overrides.actions?.some((row) => row.id === id);
  const kept = keptActionEdits(review, id);
  const { up, down } = kept ?? {};
  const editLabel = overridden || kept ? "Edit" : "Customize";
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
      <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-3">
        <RepoActionSummary action={action} isDefault={isDefault} source={source} />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {kept && (
          <>
            <RowButton
              label={`Move ${name} up`}
              tooltip="Move up"
              disabled={disabled || !up}
              onClick={() => up && save(up)}
            >
              <ChevronUp />
            </RowButton>
            <RowButton
              label={`Move ${name} down`}
              tooltip="Move down"
              disabled={disabled || !down}
              onClick={() => down && save(down)}
            >
              <ChevronDown />
            </RowButton>
          </>
        )}
        <DefaultActionButton
          name={name}
          isDefault={isDefault}
          disabled={disabled || defaultUnknown}
          onSelect={onSetDefault}
        />
        {onGiveToAllRunners && (
          <RowButton
            label={`Use ${name} on all runners`}
            tooltip="Use on all runners"
            disabled={disabled}
            onClick={onGiveToAllRunners}
          >
            <Network />
          </RowButton>
        )}
        {kept && !overridden && (
          <RepositoryControl
            status="local"
            subject={name}
            items={[]}
            onSave={share && (() => share({ name: "actions", entry: id }, action))}
            disabled={disabled}
            iconOnly
          />
        )}
        {overridden && (
          <RowButton
            label={`Reset ${name}`}
            tooltip="Reset"
            disabled={disabled}
            onClick={() => save({ actions: [{ type: "clear", id }] })}
          >
            <RotateCcw />
          </RowButton>
        )}
        <RowButton
          label={`${editLabel} ${name}`}
          tooltip={editLabel}
          disabled={disabled}
          onClick={(event) => onEdit(event.currentTarget)}
        >
          <Pencil />
        </RowButton>
        {kept && (
          <RowButton
            label={`Delete ${name}`}
            tooltip="Delete"
            destructive
            disabled={disabled}
            onClick={() => save(kept.remove)}
          >
            <Trash2 />
          </RowButton>
        )}
      </div>
    </li>
  );
}

/** The actions of a review, with the controls that change them on its runner. */
export function ActionOverrides({
  actions,
  defaultActionId,
  setDefault,
  giveToAllRunners,
  runnerOnly,
  caption,
  review,
  save,
  share,
  disabled,
  saving,
  mutation,
  runnerName,
  error,
}: Props & {
  actions: readonly RepoAction[];
  defaultActionId: string | null;
  setDefault: (id: string) => void;
  /** Moves an action that only this runner has to the workspace. */
  giveToAllRunners: (action: RepoAction, asDefault: boolean, done?: () => void) => void;
  runnerOnly: ReturnType<typeof useRunnerOnlyActions>;
}) {
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  const { editor, show, close } = useSettingsEditor<RepoAction | null>();
  const nextDefault = useSettingsEditor<RepoAction>();
  const open = (button: HTMLButtonElement, action: RepoAction | null) => {
    trigger.current = button;
    mutation.reset();
    show(action);
  };
  return (
    <section className={cn("grid min-w-0", caption ? "gap-2" : "gap-3")}>
      {caption ?? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-medium">Repository actions</h4>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={(event) => open(event.currentTarget, null)}
          >
            <Plus />
            Add action
          </Button>
        </div>
      )}
      {actions.length > 0 && (
        <TooltipProvider>
          <ul
            aria-busy={saving}
            className={cn(
              "min-w-0 divide-y divide-border rounded-md border border-border bg-card",
              BUSY_CLASS,
            )}
          >
            {actions.map((action) => (
              <ActionRow
                key={action.id}
                review={review}
                action={action}
                isDefault={action.id === defaultActionId}
                source={caption ? undefined : checkoutSource(review, "actions", action.id)}
                disabled={disabled}
                save={save}
                share={share}
                defaultUnknown={runnerOnly.unknown}
                onSetDefault={() => {
                  if (!runnerOnly.isRunnerOnly(action.id)) return setDefault(action.id);
                  mutation.reset();
                  nextDefault.show(action);
                }}
                onGiveToAllRunners={
                  runnerOnly.isRunnerOnly(action.id) ? () => giveToAllRunners(action, false) : null
                }
                onEdit={(button) => open(button, action)}
              />
            ))}
          </ul>
        </TooltipProvider>
      )}
      {nextDefault.editor && (
        <UseOnAllRunnersDialog
          key={nextDefault.editor.key}
          open={nextDefault.editor.open}
          action={nextDefault.editor.value}
          runnerName={runnerName}
          pending={mutation.isPending}
          disabled={disabled}
          error={error}
          onClose={() => {
            mutation.reset();
            nextDefault.close();
          }}
          onSubmit={(action) => giveToAllRunners(action, true, nextDefault.close)}
        />
      )}
      {editor && (
        <RepoActionDialog
          key={editor.key}
          onCloseAutoFocus={onCloseAutoFocus}
          open={editor.open}
          runnerName={runnerName}
          action={editor.value}
          saving={mutation.isPending}
          saveError={error}
          onOpenChange={(open) => {
            if (!open) {
              mutation.reset();
              close();
            }
          }}
          onSave={(fields) => {
            const action = editor.value
              ? { ...fields, id: editor.value.id }
              : createRepoAction(fields);
            save({ actions: [{ id: action.id, type: "set", value: action }] }, close);
          }}
          disabled={disabled}
        />
      )}
    </section>
  );
}

/** Asks to give an action to each runner before it becomes the default of the workspace. */
function UseOnAllRunnersDialog({
  open,
  action,
  runnerName,
  pending,
  disabled,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  action: RepoAction;
  runnerName: string | undefined;
  pending: boolean;
  disabled: boolean;
  error: string | undefined;
  onClose: () => void;
  onSubmit: (action: RepoAction) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <SettingsDialogForm
        title={`Use ${action.name} on all runners?`}
        description={`The default action applies to every runner of the workspace. Only ${runnerName ?? "this runner"} has this action.`}
        className="max-w-lg"
        pending={pending}
        disabled={disabled}
        error={error}
        submitLabel="Use and set as default"
        onSubmit={() => onSubmit(action)}
      >
        <div className="flex min-w-0 items-center gap-3">
          <RepoActionSummary action={action} isDefault={false} />
        </div>
        {action.runOnWorktreeCreate && (
          <p className="text-sm text-muted-foreground">
            It will also run on each runner when a worktree is created.
          </p>
        )}
      </SettingsDialogForm>
    </Dialog>
  );
}

const LIST_TEXT = {
  beforeWorktreeRemoval: {
    label: "Before worktree removal",
    empty: "No commands",
    inputLabel: "One command per line",
    placeholder: "bun run clean",
    hint: "Leave empty to run nothing.",
  },
  worktreeCopyPaths: {
    label: "Files to copy to worktrees",
    empty: "No files",
    inputLabel: "One path per line",
    placeholder: "config/dev.json",
    hint: "Use paths relative to the repository. Leave empty to copy nothing.",
  },
};

/** The removal commands or the copied files of a review, with the controls that change them. */
export function ListField({
  name,
  caption,
  review,
  disabled,
  saving,
  save,
  share,
  mutation,
  runnerName,
  error,
}: Props & { name: ListOverride }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const list = useCheckoutListOverride(review, name, (patch, reset) =>
    save(patch, () => {
      reset?.();
      setEditing(false);
    }),
  );
  const { label, empty, inputLabel, placeholder, hint } = LIST_TEXT[name];
  const editLabel = list.overridden || list.remove ? "Edit" : "Customize";
  const toggle = (open: boolean) => {
    if (mutation.isPending) return;
    list.reset();
    mutation.reset();
    setEditing(open);
  };
  return (
    <div aria-busy={saving} className={cn("grid min-w-0", caption ? "gap-2" : "gap-3", BUSY_CLASS)}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          {caption ?? (
            <>
              <h4 className="text-sm font-medium">{label}</h4>
              <p className="text-xs text-muted-foreground">
                {list.value ? checkoutSource(review, name) : empty}
              </p>
            </>
          )}
        </div>
        {list.overridden && (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            disabled={disabled}
            className="max-sm:size-10"
            onClick={list.clear}
            aria-label={`Reset ${label}`}
          >
            <RotateCcw /> <span className="max-sm:hidden">Reset</span>
          </Button>
        )}
        {list.remove && !caption && (
          <RepositoryControl
            status="local"
            subject={label}
            items={[]}
            onSave={share && (() => share({ name }, list.saved))}
            disabled={disabled}
            iconOnly
          />
        )}
        {list.remove && (
          <Button
            size="sm"
            variant="destructiveGhost"
            type="button"
            disabled={disabled}
            className="max-sm:size-10"
            onClick={list.remove}
            aria-label={`Delete ${label}`}
          >
            <Trash2 /> <span className="max-sm:hidden">Delete</span>
          </Button>
        )}
        <Dialog open={editing} onOpenChange={toggle}>
          <DialogTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              type="button"
              disabled={disabled}
              className="max-sm:size-10"
              aria-label={`${editLabel} ${label}`}
            >
              <Pencil /> <span className="max-sm:hidden">{editLabel}</span>
            </Button>
          </DialogTrigger>
          <SettingsDialogForm
            title={label}
            {...(runnerName && { description: `Applies only to ${runnerName}.` })}
            className="max-w-lg"
            pending={mutation.isPending}
            disabled={disabled}
            canSubmit={list.canSave}
            error={error}
            submitLabel="Save changes"
            onSubmit={list.save}
          >
            <div className="grid gap-2">
              <Label htmlFor={id}>{inputLabel}</Label>
              <Textarea
                id={id}
                rows={5}
                className="font-mono"
                value={list.value}
                readOnly={disabled}
                placeholder={placeholder}
                onChange={(event) => list.setDraft(event.currentTarget.value)}
              />
              <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
          </SettingsDialogForm>
        </Dialog>
      </div>
      {(list.value || caption) && (
        <pre className="select-text whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-3 text-xs">
          {list.value || empty}
        </pre>
      )}
    </div>
  );
}

/** The edits of the values that a runner keeps. Each edit saves at once, outside the Settings draft. */
export function useCheckoutEdits({
  review,
  workspace,
  runnerName,
  disabled,
  unavailable,
}: {
  review: RepoSharedSettingsReview;
  workspace: Pick<WorkspaceRecord, "checkouts">;
  runnerName: string | undefined;
  disabled: boolean;
  unavailable?: string | undefined;
}) {
  const runnerOnly = useRunnerOnlyActions(review, workspace);
  const edit = useSaveWorkspaceSetting(checkoutValuesMutationKey);
  const sharing = useShareKeptValue(review);
  const { runnerId, workspaceId, repoPath } = review;
  const saving = edit.isPending || sharing.isPending;
  const saveError = edit.error
    ? checkoutSetupError(edit.error)
    : sharing.error
      ? errorMessage(sharing.error)
      : (runnerOnly.error?.message ?? undefined);
  const save: SaveOverride = (overrides, onSuccess) => {
    sharing.reset();
    edit.mutate(
      { scope: { runnerId, workspaceId, repoPath }, overrides },
      onSuccess ? { onSuccess } : undefined,
    );
  };
  return {
    saveError,
    setDefault: (defaultActionId: string) => edit.mutate({ workspaceId, defaultActionId }),
    giveToAllRunners: (action: RepoAction, asDefault: boolean, onSuccess?: () => void) => {
      sharing.reset();
      edit.mutate(
        { scope: { runnerId, workspaceId, repoPath }, move: { review, action, asDefault } },
        onSuccess ? { onSuccess } : undefined,
      );
    },
    runnerOnly,
    values: {
      review,
      disabled,
      saving,
      save,
      share: sharing.share,
      runnerName,
      mutation: edit,
      error: unavailable ?? saveError,
    } satisfies Props,
  };
}

export function SettingsCheckoutOverrides(props: Parameters<typeof useCheckoutEdits>[0]) {
  const { review, runnerName, unavailable } = props;
  const { saveError, setDefault, giveToAllRunners, runnerOnly, values } = useCheckoutEdits(props);
  const { actions } = review.effective;
  return (
    <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      {review.blocked && (
        <p role="alert" className="text-xs text-destructive">
          {review.blocked.problem.message} {review.blocked.problem.nextAction}
        </p>
      )}
      <div className="grid min-w-0 divide-y divide-border [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
        <ActionOverrides
          {...values}
          actions={actions.items}
          defaultActionId={actions.defaultActionId}
          setDefault={setDefault}
          giveToAllRunners={giveToAllRunners}
          runnerOnly={runnerOnly}
        />
        <ListField {...values} name="beforeWorktreeRemoval" />
        <ListField {...values} name="worktreeCopyPaths" />
        <div>
          <SettingsWorkspaceEnvironment
            target={{ runnerName, review }}
            disabled={values.disabled || values.saving}
            unavailable={unavailable}
          />
        </div>
      </div>
      {saveError ? (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      ) : values.saving ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin" />
          Saving settings…
        </p>
      ) : null}
    </section>
  );
}
