import type {
  RepoAction,
  RepoSharedSettingsReview,
  RunnerSummary,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import {
  type ListOverride,
  runnerActionsOf,
  runnerKeeps,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { useRunnerName } from "@openducktor/frontend-core/queries/runners";
import { useSharedRepoSettingsReview } from "@openducktor/frontend-core/queries/shared-repo-files";
import { repoConfigQueryOptionsOrSkip } from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useContext } from "react";
import {
  RepositorySharingContext,
  useSharedSetting,
} from "./repository-sharing/repository-sharing-context";
import { HintAction } from "./repository-sharing/sharing-control";
import { ActionOverrides, ListField, useCheckoutEdits } from "./settings-checkout-overrides";
import { RunnerFolders } from "./settings-runner-folders";

export type RepositoryRunner = {
  runner: RunnerSummary;
  workspace: WorkspaceRecord;
  disabled: boolean;
};

/** The folders of the repository on the runner. The title of the group tells when it is offline. */
export function RepositoryRunnerFolders({
  runner,
  workspace,
  disabled,
}: RepositoryRunner): ReactElement | null {
  const checkout = workspace.checkouts.find((row) => row.runnerId === runner.runnerId)?.checkout;
  const online = runner.status === "online";
  if (!checkout)
    return online ? <p className="text-sm text-muted-foreground">Folder unavailable</p> : null;
  return (
    <RunnerFolders
      key={checkout.repoPath}
      checkout={{ ...checkout, runnerId: runner.runnerId }}
      workspaceId={workspace.workspaceId}
      disabled={disabled || !online}
    />
  );
}

/**
 * The review of the shown checkout. An offline runner keeps the last one that it gave. It waits for
 * the workspace actions, because they decide the buttons of each action row.
 */
export function useRepositoryRunnerReview(repositoryRunner: RepositoryRunner | null) {
  const review = useContext(RepositorySharingContext)?.sharing.review;
  const scope = repositoryRunner && {
    workspaceId: repositoryRunner.workspace.workspaceId,
    runnerId: repositoryRunner.runner.runnerId,
  };
  const last = useSharedRepoSettingsReview(scope, false).data;
  const workspaceConfig = useQuery(repoConfigQueryOptionsOrSkip(scope && scope.workspaceId, null));
  return scope && workspaceConfig.isPending ? undefined : (review ?? last);
}

/** The runner of the Scripts settings and the review with the values that it keeps. */
export type RunnerValues = RepositoryRunner & {
  review: RepoSharedSettingsReview;
};

/** Tells why the values that the runner keeps are locked, or unknown without a review. */
export function RepositoryRunnerOffline({
  runner,
  review,
}: {
  runner: RunnerSummary;
  review: RepoSharedSettingsReview | undefined;
}): ReactElement | null {
  const keepsValues =
    !review ||
    runnerActionsOf(review).length > 0 ||
    runnerKeeps(review, { name: "beforeWorktreeRemoval" }) ||
    runnerKeeps(review, { name: "worktreeCopyPaths" });
  if (runner.status === "online" || !keepsValues) return null;
  return <RunnerStatus runner={runner} expanded className="text-sm" />;
}

/**
 * One line over the values that the runner keeps: that the footer of Settings does not save them,
 * and the name of the runner when the user has more than one.
 */
function RunnerValueCaption({
  runnerName,
  online,
  inUse = false,
  replacedByDraft = null,
  error,
}: {
  /** Undefined for the only runner in use. */
  runnerName: string | undefined;
  online: boolean;
  /** True for a value that applies in place of the field over it. */
  inUse?: boolean;
  /** The undo of an unsaved edit of the field over the value, which replaces the value. */
  replacedByDraft?: { disabled: boolean; undo: () => void } | null;
  error: string | undefined;
}): ReactElement {
  if (error)
    return (
      <p role="alert" className="text-xs text-destructive-muted">
        {error}
      </p>
    );
  const use = inUse && !replacedByDraft;
  const place = runnerName ? `${use ? "In use on" : "On"} ${runnerName}` : use && "In use";
  const status = replacedByDraft
    ? "Save settings replaces this value"
    : online && "Changes save immediately";
  return (
    <p className="text-xs text-muted-foreground">
      {[place, status].filter(Boolean).join(" · ")}
      {replacedByDraft && (
        <>
          {" · "}
          <HintAction disabled={replacedByDraft.disabled} onClick={replacedByDraft.undo}>
            Use it
          </HintAction>
        </>
      )}
    </p>
  );
}

function useRunnerValueEdits({ runner, disabled, review }: Omit<RunnerValues, "workspace">) {
  const online = runner.status === "online";
  const runnerName = useRunnerName(runner);
  const { values, saveError } = useCheckoutEdits({
    review,
    runnerName,
    disabled: disabled || !online,
  });
  return { values, caption: { runnerName, online, error: saveError } };
}

/** The actions that only the runner has, with the rows of the runner dialog. */
export function RunnerActions({
  actions,
  defaultActionId,
  onDefaultChange,
  ...props
}: RunnerValues & {
  actions: readonly RepoAction[];
  defaultActionId: string | null;
  /** Both lists share one default, so the Settings draft takes it too and cannot save an older one. */
  onDefaultChange: (actionId: string) => void;
}): ReactElement {
  const { values, caption } = useRunnerValueEdits(props);
  return (
    <ActionOverrides
      {...values}
      actions={actions}
      defaultActionId={defaultActionId}
      workspace={props.workspace}
      onDefaultChange={onDefaultChange}
      caption={<RunnerValueCaption {...caption} />}
    />
  );
}

/** The removal commands or the copied files that the runner keeps, under the field of the list. */
export function RunnerList({
  name,
  ...props
}: RunnerValues & { name: ListOverride }): ReactElement | null {
  const { review } = props;
  const { values, caption } = useRunnerValueEdits(props);
  const setting = useSharedSetting({ name });
  if (!runnerKeeps(review, { name })) return null;
  return (
    <ListField
      {...values}
      name={name}
      caption={
        <RunnerValueCaption
          {...caption}
          inUse={!review.blocked?.names.includes(name)}
          replacedByDraft={
            setting?.followKept ? { disabled: setting.disabled, undo: setting.followKept } : null
          }
        />
      }
    />
  );
}
