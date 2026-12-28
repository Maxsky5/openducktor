import type { RepoAction, RepoSharedSettingsReview } from "@openducktor/contracts";
import {
  checkoutSource,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { LoaderCircle, Pencil, Plus, RotateCcw } from "lucide-react";
import { useId, useState } from "react";
import { useSettingsDialogFocus } from "./use-settings-dialog-focus";
import { useSettingsEditor } from "./use-settings-editor";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { SettingsDialogForm } from "./settings-dialog-form";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { createRepoAction } from "./repo-actions-draft";
import { RepoActionDialog } from "./settings-repo-action-dialog";
import { SettingsWorkspaceEnvironment } from "./settings-workspace-environment";

type Props = {
  review: RepoSharedSettingsReview;
  disabled: boolean;
  error: string | undefined;
  save: SaveOverride;
  runnerName: string;
  mutation: ReturnType<typeof useSaveWorkspaceSetting>;
};

function ActionOverrides({ review, save, disabled, mutation, runnerName, error }: Props) {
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
        <ul className="min-w-0 divide-y divide-border rounded-lg border border-border">
          {actions.items.map((action) => {
            const overridden = review.overrides.actions?.some((row) => row.id === action.id);
            return (
              <li key={action.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
                <div className="grid min-w-0 flex-[1_1_12rem] gap-1 text-xs">
                  <span className="break-words text-sm font-medium">
                    {action.name}
                    {actions.defaultActionId === action.id ? " · Default" : ""}
                  </span>
                  <code className="select-text whitespace-pre-wrap break-all">
                    {action.command}
                  </code>
                  <span className="text-muted-foreground">
                    {checkoutSource(review, "actions", action.id)}
                    {action.runOnWorktreeCreate &&
                      (action.waitBeforeAgentStart
                        ? " · Runs before the agent starts"
                        : " · Runs on worktree creation")}
                  </span>
                </div>
                {overridden && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    aria-label={`Reset ${action.name}`}
                    onClick={() => save({ actions: [{ type: "clear", id: action.id }] })}
                  >
                    <RotateCcw /> Reset
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={(event) => open(event.currentTarget, action)}
                  aria-label={`${overridden ? "Edit" : "Customize"} ${action.name}`}
                >
                  <Pencil /> {overridden ? "Edit" : "Customize"}
                </Button>
              </li>
            );
          })}
        </ul>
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
  const busy = disabled || edit.isPending;
  const saveError = edit.error ? checkoutSetupError(edit.error) : undefined;
  const save: SaveOverride = (overrides, onSuccess) => {
    const { runnerId, repoPath } = review;
    edit.mutate(
      { scope: { runnerId, workspaceId, repoPath }, overrides },
      onSuccess ? { onSuccess } : undefined,
    );
  };
  const shared = {
    review,
    disabled: busy,
    save,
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
        <ActionOverrides {...shared} />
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
      ) : edit.isPending ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin" />
          Saving settings…
        </p>
      ) : null}
    </section>
  );
}
