import {
  type RepoAction,
  type RepoSharedSettingsReview,
  type SharedSettingTarget,
  type SharedSettingValue,
  withSharedSettingFileValue,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import { useSharedRepoSettingsWrites } from "@openducktor/frontend-core/queries/shared-repo-files";
import {
  checkoutSource,
  keptActionEdits,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import {
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useId, useState } from "react";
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
import { createRepoAction } from "./repo-actions-draft";
import { RepoActionDialog } from "./settings-repo-action-dialog";
import { DefaultActionButton, RowButton } from "./settings-row-button";
import { SettingsWorkspaceEnvironment } from "./settings-workspace-environment";

type Props = {
  review: RepoSharedSettingsReview;
  disabled: boolean;
  error: string | undefined;
  save: SaveOverride;
  /** Saves a value that the upgrade kept on this runner. Null when the file cannot take it. */
  share: ((target: SharedSettingTarget, value: SharedSettingValue) => void) | null;
  runnerName: string;
  mutation: ReturnType<typeof useSaveWorkspaceSetting>;
};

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
  disabled,
  save,
  share,
  onSetDefault,
  onEdit,
}: Pick<Props, "review" | "disabled" | "save" | "share"> & {
  action: RepoAction;
  onSetDefault: () => void;
  onEdit: (button: HTMLButtonElement) => void;
}) {
  const { id, name } = action;
  const isDefault = review.effective.actions.defaultActionId === id;
  const overridden = review.overrides.actions?.some((row) => row.id === id);
  const kept = keptActionEdits(review, id);
  const { up, down } = kept ?? {};
  const editLabel = overridden ? "Edit" : "Customize";
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
      <div className="grid min-w-0 flex-[1_1_12rem] gap-1 text-xs">
        <span className="break-words text-sm font-medium">
          {name}
          {isDefault ? " · Default" : ""}
        </span>
        <code className="select-text whitespace-pre-wrap break-all">{action.command}</code>
        <span className="text-muted-foreground">
          {checkoutSource(review, "actions", id)}
          {action.runOnWorktreeCreate &&
            (action.waitBeforeAgentStart
              ? " · Runs before the agent starts"
              : " · Runs on worktree creation")}
        </span>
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
          disabled={disabled}
          onSelect={onSetDefault}
        />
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

function ActionOverrides({
  review,
  save,
  share,
  setDefault,
  disabled,
  mutation,
  runnerName,
  error,
}: Props & { setDefault: (id: string) => void }) {
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  const { editor, show, close } = useSettingsEditor<RepoAction | null>();
  const { actions } = review.effective;
  const open = (button: HTMLButtonElement, action: RepoAction | null) => {
    trigger.current = button;
    mutation.reset();
    show(action);
  };
  return (
    <section className="grid min-w-0 gap-3">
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
      {actions.items.length > 0 && (
        <TooltipProvider>
          <ul className="min-w-0 divide-y divide-border rounded-lg border border-border">
            {actions.items.map((action) => (
              <ActionRow
                key={action.id}
                review={review}
                action={action}
                disabled={disabled}
                save={save}
                share={share}
                onSetDefault={() => setDefault(action.id)}
                onEdit={(button) => open(button, action)}
              />
            ))}
          </ul>
        </TooltipProvider>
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

function ListField({
  name,
  review,
  disabled,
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
  const commands = name === "beforeWorktreeRemoval";
  const label = commands ? "Before worktree removal" : "Files to copy to worktrees";
  const toggle = (open: boolean) => {
    if (mutation.isPending) return;
    list.reset();
    mutation.reset();
    setEditing(open);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          <h4 className="text-sm font-medium">{label}</h4>
          <p className="text-xs text-muted-foreground">
            {checkoutSource(review, name)}
            {!list.value && (commands ? " · No commands" : " · No files")}
          </p>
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
        {list.remove && (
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
              aria-label={`${list.overridden ? "Edit" : "Customize"} ${label}`}
            >
              <Pencil />{" "}
              <span className="max-sm:hidden">{list.overridden ? "Edit" : "Customize"}</span>
            </Button>
          </DialogTrigger>
          <SettingsDialogForm
            title={label}
            description={`Changes apply only to ${runnerName}.`}
            className="max-w-lg"
            pending={mutation.isPending}
            disabled={disabled}
            canSubmit={list.canSave}
            error={error}
            submitLabel="Save changes"
            onSubmit={list.save}
          >
            <div className="grid gap-2">
              <Label htmlFor={id}>{commands ? "One command per line" : "One path per line"}</Label>
              <Textarea
                id={id}
                rows={5}
                className="font-mono"
                value={list.value}
                readOnly={disabled}
                placeholder={commands ? "bun run clean" : "config/dev.json"}
                onChange={(event) => list.setDraft(event.currentTarget.value)}
              />
              <p className="text-xs text-muted-foreground">
                {commands
                  ? "Leave empty to run nothing."
                  : "Use paths relative to the repository. Leave empty to copy nothing."}
              </p>
            </div>
          </SettingsDialogForm>
        </Dialog>
      </div>
      {list.value && (
        <pre className="select-text whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-3 text-xs">
          {list.value}
        </pre>
      )}
    </div>
  );
}

export function SettingsCheckoutOverrides({
  review,
  runnerName,
  workspaceId,
  disabled,
  unavailable,
}: {
  review: RepoSharedSettingsReview;
  runnerName: string;
  workspaceId: string;
  disabled: boolean;
  unavailable?: string | undefined;
}) {
  const edit = useSaveWorkspaceSetting();
  const sharing = useShareKeptValue(review);
  const saving = edit.isPending || sharing.isPending;
  const busy = disabled || saving;
  const saveError = edit.error
    ? checkoutSetupError(edit.error)
    : sharing.error
      ? errorMessage(sharing.error)
      : undefined;
  const save: SaveOverride = (overrides, onSuccess) => {
    const { runnerId, repoPath } = review;
    sharing.reset();
    edit.mutate(
      { scope: { runnerId, workspaceId, repoPath }, overrides },
      onSuccess ? { onSuccess } : undefined,
    );
  };
  const shared = {
    review,
    disabled: busy,
    save,
    share: sharing.share,
    runnerName,
    mutation: edit,
    error: unavailable ?? saveError,
  };
  return (
    <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      {review.blocked && (
        <p role="alert" className="text-xs text-destructive">
          {review.blocked.problem.message} {review.blocked.problem.nextAction}
        </p>
      )}
      <div className="grid min-w-0 divide-y divide-border [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
        <ActionOverrides
          {...shared}
          setDefault={(defaultActionId) => edit.mutate({ workspaceId, defaultActionId })}
        />
        <ListField {...shared} name="beforeWorktreeRemoval" />
        <ListField {...shared} name="worktreeCopyPaths" />
        <div>
          <SettingsWorkspaceEnvironment
            target={{ runnerName, review }}
            disabled={busy}
            unavailable={unavailable}
          />
        </div>
      </div>
      {saveError ? (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      ) : saving ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin" />
          Saving settings…
        </p>
      ) : null}
    </section>
  );
}
