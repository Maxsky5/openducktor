import type { BranchUpdateResult, RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { repositoriesForRunner } from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
  branchUpdateProblem,
  useBranchUpdates,
} from "@openducktor/frontend-core/git/use-branch-auto-update";
import { formatDateTime } from "@openducktor/frontend-core/lib/date-time";
import { Check, ChevronRight, Link2, Settings2 } from "lucide-react";
import { BranchUpdateNotice } from "@/components/features/repository/branch-update-notice";
import { Spinner } from "@/components/ui/spinner";
import { LinkWorkspaceDialog } from "@/components/features/repository/link-workspace-dialog";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Button } from "@/components/ui/button";
import { PathText } from "@/components/ui/path-text";
import { RunnerRepositoryDialog } from "./settings-runner-repository-dialog";
import { useDialogEditor } from "@/components/ui/use-dialog-editor";

export type RunnerRepositorySettings = {
  workspaces: readonly WorkspaceRecord[];
  saving: boolean;
  onConfigureGit: (workspaceId: string) => void;
};

type Props = {
  runner: RunnerSummary;
  settings: RunnerRepositorySettings;
};

export function RunnerRepositories({ runner, settings }: Props) {
  const online = runner.status === "online";
  const entries = repositoriesForRunner(settings.workspaces, runner.runnerId);
  const branchUpdates = useBranchUpdates(entries.map(({ workspace }) => workspace.workspaceId));
  const { editor: link, show: showLink, close: closeLink } = useDialogEditor<string>();
  const linkWorkspace = settings.workspaces.find((row) => row.workspaceId === link?.value);
  return (
    <section className="@container grid min-w-0 gap-3">
      <h3 className="text-sm font-semibold">Repositories</h3>
      {branchUpdates.error ? (
        <p role="alert" className="text-xs text-destructive">
          OpenDucktor could not load the state of the automatic branch updates:{" "}
          {branchUpdates.error.message} Close and reopen Settings to try again.
        </p>
      ) : null}
      {!entries.length ? (
        <p className="text-sm text-muted-foreground">No open repositories.</p>
      ) : (
        <ul className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {entries.map(({ workspace, linked, folder }) => {
            const { workspaceName, workspaceId } = workspace;
            const update = branchUpdates.resultOf({ workspaceId, runnerId: runner.runnerId });
            const problem = branchUpdateProblem(update);
            return (
              <li key={workspaceId} className="min-w-0">
                <div className="relative flex min-h-[4.125rem] min-w-0 items-center gap-3 px-4 py-3">
                  <WorkspaceTile workspace={workspace} size="md" className="shrink-0" />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="truncate text-sm font-medium">{workspaceName}</span>
                    {folder ? (
                      <PathText
                        path={folder.repoPath}
                        className="text-xs text-muted-foreground @max-[25rem]:hidden"
                      />
                    ) : linked && online ? (
                      <span className="text-xs text-muted-foreground">Folder unavailable</span>
                    ) : null}
                  </span>
                  {update !== undefined && !problem ? <BranchUpdateState result={update} /> : null}
                  {linked ? (
                    <RunnerRepositoryDialog
                      runner={runner}
                      workspace={workspace}
                      disabled={!online || !folder || settings.saving}
                      className="@max-[25rem]:-mr-3 @max-[25rem]:size-10 @max-[25rem]:border-transparent @max-[25rem]:bg-transparent @max-[25rem]:p-0 @max-[25rem]:shadow-none @max-[25rem]:after:absolute @max-[25rem]:after:inset-0"
                    >
                      <Settings2 className="@max-[25rem]:hidden" />
                      <span className="@max-[25rem]:sr-only">Configure</span>
                      <ChevronRight className="hidden text-muted-foreground @max-[25rem]:block" />
                    </RunnerRepositoryDialog>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Link repository ${workspaceName}`}
                      disabled={!online || settings.saving}
                      onClick={() => showLink(workspaceId)}
                    >
                      <Link2 /> Link repository
                    </Button>
                  )}
                </div>
                {problem ? (
                  // The text starts below the repository name, after the tile and its gap.
                  <div className="pr-4 pb-4 pl-16 @max-[25rem]:pl-4">
                    <BranchUpdateNotice
                      checkout={{ workspaceId, runnerId: runner.runnerId }}
                      problem={problem}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {link && linkWorkspace ? (
        <LinkWorkspaceDialog
          key={link.key}
          open={link.open}
          workspace={linkWorkspace}
          runner={runner}
          onClose={closeLink}
          onConfigureGit={settings.onConfigureGit}
        />
      ) : null}
    </section>
  );
}

/** An automatic update without a problem. It stays quiet, because the user has nothing to do. */
function BranchUpdateState({ result }: { result: BranchUpdateResult | null }) {
  const className =
    "flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground @max-[32rem]:hidden";
  if (!result)
    return (
      <span className={className}>
        <Spinner className="size-3.5" />
        Checking for new commits…
      </span>
    );
  return (
    <span
      className={className}
      title={`OpenDucktor updates this branch automatically. Last checked ${formatDateTime(result.checkedAt)}.`}
    >
      <Check className="size-3.5 text-success-icon" aria-hidden="true" />
      {result.branch} is up to date
    </span>
  );
}
