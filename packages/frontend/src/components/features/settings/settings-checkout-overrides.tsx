import type { RepoAction, RepoSharedSettingsReview } from "@openducktor/contracts";
import {
  checkoutSource,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useSaveWorkspaceOverride,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { createRepoAction } from "./repo-actions-draft";
import { RepoActionDialog } from "./settings-repo-action-dialog";
import { SettingsWorkspaceEnvironment } from "./settings-workspace-environment";

type Props = {
  review: RepoSharedSettingsReview;
  runnerName: string;
  disabled: boolean;
  save: SaveOverride;
};

function ActionOverrides({
  review,
  save,
  disabled,
  runnerName,
  saving,
  error,
  reset,
}: Props & { saving: boolean; error: Error | null; reset: () => void }) {
  const [edit, setEdit] = useState<RepoAction | null>();
  const { actions } = review.effective;
  return (
    <section className="grid gap-2">
      <h4 className="text-sm font-medium">Actions on {runnerName}</h4>
      {actions.items.map((action) => (
        <div key={action.id} className="grid gap-2 rounded-md border border-border p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {action.name}
              {actions.defaultActionId === action.id ? " · Default" : ""}
            </span>
            <span className="text-muted-foreground">
              {checkoutSource(review, "actions", action.id)}
            </span>
          </div>
          <code className="whitespace-pre-wrap break-all">{action.command}</code>
          {action.runOnWorktreeCreate ? (
            <p>
              Runs on worktree creation
              {action.waitBeforeAgentStart ? ". The agent waits for it to finish." : "."}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                reset();
                setEdit(action);
              }}
              aria-label={`Override ${action.name} on ${runnerName}`}
            >
              Edit on runner
            </Button>
            {review.overrides.actions?.some((row) => row.id === action.id) ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => save({ actions: [{ type: "clear", id: action.id }] })}
              >
                Clear override
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={disabled}
        onClick={() => {
          reset();
          setEdit(null);
        }}
      >
        Add runner action
      </Button>
      {edit !== undefined ? (
        <RepoActionDialog
          open
          action={edit}
          saving={saving}
          saveError={error ? checkoutSetupError(error) : undefined}
          onOpenChange={(open) => {
            if (!open) setEdit(undefined);
          }}
          onSave={(fields) => {
            const action = edit ? { ...fields, id: edit.id } : createRepoAction(fields);
            save({ actions: [{ id: action.id, type: "set", value: action }] }, () =>
              setEdit(undefined),
            );
          }}
          disabled={disabled}
        />
      ) : null}
    </section>
  );
}

function ListField({ name, review, disabled, save }: Props & { name: ListOverride }) {
  const id = useId();
  const list = useCheckoutListOverride(review, name, save);
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>
        {name === "beforeWorktreeRemoval"
          ? "Runner commands before worktree removal"
          : "Runner files to copy to worktrees"}
      </Label>
      <p className="text-xs text-muted-foreground">
        {checkoutSource(review, name)} · One item per line. Save a blank list to run or copy
        nothing.
      </p>
      <Textarea
        id={id}
        rows={3}
        className="font-mono"
        value={list.value}
        disabled={disabled}
        onChange={(event) => list.setDraft(event.currentTarget.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={disabled || !list.canSave}
          onClick={list.save}
        >
          Save runner list
        </Button>
        {list.changed ? (
          <Button size="sm" variant="ghost" type="button" disabled={disabled} onClick={list.reset}>
            Discard list edits
          </Button>
        ) : null}
        {list.overridden ? (
          <Button size="sm" variant="ghost" type="button" disabled={disabled} onClick={list.clear}>
            Clear override
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SettingsCheckoutOverrides({
  review,
  runnerName,
  workspaceId,
  environment,
  disabled,
}: {
  review: RepoSharedSettingsReview | undefined;
  runnerName: string | undefined;
  workspaceId: string;
  environment: Record<string, string>;
  disabled: boolean;
}) {
  const edit = useSaveWorkspaceOverride();
  const busy = disabled || edit.isPending;
  const save: SaveOverride = (overrides, onSuccess) => {
    if (!review) return;
    const { runnerId, repoPath } = review;
    edit.mutate(
      { scope: { runnerId, workspaceId, repoPath }, overrides },
      onSuccess ? { onSuccess } : undefined,
    );
  };
  const props = review && runnerName ? { review, runnerName, disabled: busy, save } : null;
  return (
    <div className="grid min-w-0 gap-5 p-4">
      <div className="grid gap-1">
        <h3 className="text-sm font-semibold">Workspace environment and runner overrides</h3>
        <p className="text-xs text-muted-foreground">
          Each button below saves immediately. Runner overrides take priority over server values and
          trusted repository files.
        </p>
      </div>
      <SettingsWorkspaceEnvironment
        label="Server variables"
        disabled={busy}
        values={environment}
        overrides={environment}
        onSave={(environment, onSuccess) =>
          edit.mutate({ workspaceId, environment }, { onSuccess })
        }
      />
      {props && review ? (
        <div className="grid min-w-0 gap-5 rounded-xl border border-border p-4">
          <h3 className="text-sm font-semibold">Effective settings on {runnerName}</h3>
          {review.blocked ? (
            <p role="alert" className="text-xs text-destructive">
              {review.blocked.problem.message} {review.blocked.problem.nextAction}
            </p>
          ) : null}
          <SettingsWorkspaceEnvironment
            label="Runner variables"
            values={review.effective.environment}
            overrides={review.overrides.environment ?? {}}
            source={(key) => checkoutSource(review, "environment", key)}
            disabled={busy}
            onSave={(environment, done) => save({ environment }, done)}
          />
          <ActionOverrides
            {...props}
            saving={edit.isPending}
            error={edit.error}
            reset={edit.reset}
          />
          <ListField {...props} name="beforeWorktreeRemoval" />
          <ListField {...props} name="worktreeCopyPaths" />
        </div>
      ) : null}
      {edit.isPending ? (
        <p role="status" className="flex gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin" />
          Saving settings…
        </p>
      ) : null}
      {edit.error ? (
        <p role="alert" className="text-sm text-destructive">
          {checkoutSetupError(edit.error)}
        </p>
      ) : null}
    </div>
  );
}
