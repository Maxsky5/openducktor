import type {
  RepoSharedSettingsReview,
  RunnerSummary,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { runnerUnavailable } from "@openducktor/frontend-core/connection/runner-selection";
import { checkoutOnlyValues } from "@openducktor/frontend-core/queries/checkout-overrides";
import { Settings2 } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { RunnerRepositoryDialog } from "./settings-runner-repository-dialog";

export type RepositoryRunner = {
  runner: RunnerSummary;
  workspace: WorkspaceRecord;
  disabled: boolean;
};

/** Repository settings that the runner keeps. The button opens them, as Runners does. */
function RepositoryRunnerRow({
  runner,
  workspace,
  disabled,
  children,
}: RepositoryRunner & { children: ReactNode }): ReactElement {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-md border border-border bg-well-40 p-3">
      <div className="grid min-w-0 flex-1 gap-1 text-sm">{children}</div>
      <RunnerRepositoryDialog
        runner={runner}
        workspace={workspace}
        disabled={disabled || runner.status !== "online"}
        className="shrink-0"
      >
        <Settings2 /> Configure
      </RunnerRepositoryDialog>
    </div>
  );
}

function FolderPath({ label, path }: { label: string; path: string }): ReactElement {
  return (
    <div className="grid min-w-0 gap-x-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-baseline">
      <dt className="font-medium">{label}</dt>
      <dd
        title={path}
        className="truncate text-xs text-muted-foreground [direction:rtl] [text-align:left]"
      >
        <bdi dir="ltr">{path}</bdi>
      </dd>
    </div>
  );
}

export function RepositoryRunnerFolders(props: RepositoryRunner): ReactElement {
  const { runner, workspace } = props;
  const checkout = workspace.checkouts.find((row) => row.runnerId === runner.runnerId)?.checkout;
  const missing = runnerUnavailable(runner) ?? "Folder unavailable";
  return (
    <RepositoryRunnerRow {...props}>
      <dl className="grid min-w-0 gap-1.5">
        <FolderPath label="Repository folder" path={checkout?.repoPath ?? missing} />
        <FolderPath
          label="Worktree folder"
          path={
            checkout
              ? (checkout.configuredWorktreeBasePath ??
                checkout.defaultWorktreeBasePath ??
                "Default folder")
              : missing
          }
        />
      </dl>
    </RepositoryRunnerRow>
  );
}

function runnerValuesText(
  { runner }: RepositoryRunner,
  review: RepoSharedSettingsReview | undefined,
) {
  const unavailable = runnerUnavailable(runner);
  if (unavailable) return unavailable;
  // The line keeps its height while the review loads.
  if (!review) return "\u00a0";
  const values = checkoutOnlyValues(review);
  return values
    ? `${values} for this runner only.`
    : "No actions, removal commands, or files for this runner only.";
}

export function RepositoryRunnerValues({
  review,
  ...props
}: RepositoryRunner & { review: RepoSharedSettingsReview | undefined }): ReactElement {
  return (
    <RepositoryRunnerRow {...props}>
      <h3 className="truncate font-medium">On {props.runner.displayName}</h3>
      <p className="text-xs text-muted-foreground">{runnerValuesText(props, review)}</p>
    </RepositoryRunnerRow>
  );
}
