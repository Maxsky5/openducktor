import type {
  CloneProtocol,
  RunnerSummary,
  WorkspaceCheckoutAttachInput,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { cloneProtocolOf, repositoryCloneUrls } from "@openducktor/core";
import { runnerUnavailable } from "@openducktor/frontend-core/connection/runner-selection";
import {
  type RunnerChoice,
  useRunners,
  useRunnerSelection,
} from "@openducktor/frontend-core/queries/runners";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  checkoutSetupError,
  useAttachCheckout,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { linkableRunners } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery } from "@tanstack/react-query";
import { FolderGit2, Link2, RefreshCw, X } from "lucide-react";
import { type ReactElement, useState } from "react";
import { RunnerPicker, RunnerStatus } from "@/components/features/runners/runner-picker";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FooterAction } from "./footer-action";
import { LoadingStatus } from "./load-status";
import { type RepositoryLayout, RepositorySource } from "./repository-source";

type LinkWorkspaceDialogProps = {
  open: boolean;
  workspace: WorkspaceRecord;
  /** The only target. Without it, the user chooses a runner that does not have the workspace. */
  runner?: RunnerSummary;
  /** The protocol that the user chose for the first checkout. */
  cloneProtocol?: CloneProtocol | undefined;
  onClose: () => void;
  onConfigureGit?: (workspaceId: string) => void;
};

/** Links a workspace to a folder or a new clone on one more runner. */
export function LinkWorkspaceDialog({
  open,
  workspace,
  runner: fixedRunner,
  cloneProtocol,
  onClose,
  onConfigureGit,
}: LinkWorkspaceDialogProps): ReactElement {
  const { workspaceId, workspaceName } = workspace;
  const attach = useAttachCheckout();
  const target = useLinkTarget(workspace, fixedRunner);
  // This keeps the current runner of the workspace, so the new link does not replace it.
  useRunnerSelection(workspace);
  const [source, setSource] = useState<"folder" | "clone">("folder");
  const [opener] = useState(() => document.activeElement);
  const config = useQuery(repoConfigQueryOptions(workspaceId, null));
  const repository = config.data ? repositoryCloneUrls(config.data.git) : null;
  const busy = attach.isPending;
  const { runner } = target;

  const link = async (runnerId: string, checkout: WorkspaceCheckoutAttachInput["source"]) => {
    try {
      await attach.mutateAsync({ workspaceId, runnerId, source: checkout });
    } catch (cause) {
      throw new Error(checkoutSetupError(cause), { cause });
    }
    onClose();
  };

  const layout: RepositoryLayout = ({ fields, action, cancel }) => (
    <>
      <DialogBody className="min-h-0 overflow-y-auto p-4 sm:px-6">{fields}</DialogBody>
      <DialogFooter className="@container/actions mt-0 flex-row border-t border-border p-3 sm:px-6 sm:py-4">
        {cancel ?? <FooterAction icon={X} label="Close" disabled={busy} onClick={onClose} />}
        {action}
      </DialogFooter>
    </>
  );

  const runnerField = <LinkRunnerField target={target} disabled={busy} />;
  const attempt = attach.variables?.runnerId === runner?.runnerId ? attach : null;
  // The workspace list can show the new link before the dialog closes.
  const settling = attempt?.isPending || attempt?.isSuccess;
  const problem = settling ? null : target.problem;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        // Each source has its own height. The height of the folder list, the tallest one, keeps the
        // dialog and its buttons still. The runner and the source share one row from `md`.
        className="h-[calc(27rem+clamp(9rem,28dvh,18rem))] max-w-5xl overflow-hidden p-0 md:h-[calc(22rem+clamp(9rem,28dvh,18rem))]"
        positionerClassName="max-sm:p-2"
        closeButton={null}
        onCloseAutoFocus={(event) => {
          // Radix returns the focus only to a dialog trigger.
          if (!(opener instanceof HTMLElement) || !opener.isConnected) return;
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="flex-row items-center gap-3 border-b border-border p-4 sm:px-6">
          <WorkspaceTile workspace={workspace} size="md" className="shrink-0" />
          <div className="grid min-w-0 gap-0.5">
            <DialogTitle>{fixedRunner ? "Link repository" : "Link another runner"}</DialogTitle>
            <DialogDescription className="wrap-anywhere">{workspaceName}</DialogDescription>
          </div>
        </DialogHeader>
        {runner && !problem ? (
          <RepositorySource
            key={runner.runnerId}
            runner={runner}
            unavailable={runnerUnavailable(runner)}
            source={source}
            onSourceChange={setSource}
            busy={busy}
            cloning={busy && attach.variables.source.kind === "clone"}
            onFolder={(repoPath) => link(runner.runnerId, { kind: "folder", repoPath })}
            onClone={({ url }, destination) =>
              link(runner.runnerId, { kind: "clone", destination, protocol: cloneProtocolOf(url) })
            }
            configuredRepository={repository}
            initialProtocol={cloneProtocol}
            missingRepository={
              repository ? null : (
                <MissingRepository
                  loading={config.isPending}
                  error={config.error}
                  onRetry={() => void config.refetch()}
                  onConfigureGit={
                    onConfigureGit &&
                    (() => {
                      onClose();
                      onConfigureGit(workspaceId);
                    })
                  }
                  disabled={busy}
                />
              )
            }
            confirmLabel="Link folder"
            confirmIcon={Link2}
            runnerField={runnerField}
          >
            {layout}
          </RepositorySource>
        ) : (
          layout({
            fields: (
              <div className="grid min-w-0 gap-4">
                {runnerField}
                {attempt?.error ? (
                  <Alert variant="destructive" className="wrap-anywhere">
                    {checkoutSetupError(attempt.error)}
                  </Alert>
                ) : null}
                {target.isPending ? (
                  <LoadingStatus>Loading runners…</LoadingStatus>
                ) : (
                  <Alert variant="warning" className="wrap-anywhere">
                    <AlertDescription>{problem}</AlertDescription>
                  </Alert>
                )}
              </div>
            ),
            action: null,
          })
        )}
      </DialogContent>
    </Dialog>
  );
}

type LinkTarget = ReturnType<typeof useLinkTarget>;

/** The chosen runner stays the target through status and link changes, until the user changes it. */
function useLinkTarget(workspace: WorkspaceRecord, fixedRunner: RunnerSummary | undefined) {
  const { data: list, error, isPending } = useRunners();
  const [chosenId, select] = useState<string | null>(null);
  const linkable = list ? linkableRunners(workspace, list.runners) : [];
  if (!fixedRunner && chosenId === null && linkable.length > 0)
    select((linkable.find(({ status }) => status === "online") ?? linkable[0]!).runnerId);

  const runnerId = fixedRunner?.runnerId ?? chosenId;
  const runner = fixedRunner ?? list?.runners.find((row) => row.runnerId === runnerId);
  const problem = linkProblem(workspace, runner, runnerId, error);
  const choice: RunnerChoice = {
    runnerId,
    runner: list?.runners.find((row) => row.runnerId === runnerId),
    list,
    select,
    // The dialog shows the problem under the field.
    reason: null,
    ready: problem === null && !!runner && runnerUnavailable(runner) === null,
    showRunner: true,
    isPending: false,
    locked: false,
    options: fixedRunner ? [] : linkable,
  };
  return { runner, problem, choice, isPending: !fixedRunner && isPending };
}

function linkProblem(
  workspace: WorkspaceRecord,
  runner: RunnerSummary | undefined,
  runnerId: string | null,
  error: Error | null,
) {
  if (!runner) {
    if (error) return error.message;
    return runnerId
      ? "This runner is no longer registered. Select another runner."
      : "Every active runner has this workspace. Connect a new runner under Runners.";
  }
  if (workspace.checkouts.some((row) => row.runnerId === runnerId))
    return `${runner.displayName} already has this workspace. Review its folder under Runners.`;
  return null;
}

function LinkRunnerField({ target, disabled }: { target: LinkTarget; disabled: boolean }) {
  const { choice, runner } = target;
  if (choice.options.some((row) => row.runnerId !== choice.runnerId))
    return <RunnerPicker choice={choice} disabled={disabled} />;
  if (!runner) return null;
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <span className="text-sm font-medium">Runner</span>
      <RunnerStatus runner={runner} expanded className="min-h-9 text-sm text-foreground" />
    </div>
  );
}

function MissingRepository({
  loading,
  error,
  disabled,
  onRetry,
  onConfigureGit,
}: {
  loading: boolean;
  error: Error | null;
  disabled: boolean;
  onRetry: () => void;
  onConfigureGit: (() => void) | undefined;
}) {
  if (loading) return <LoadingStatus>Reading the Git configuration…</LoadingStatus>;
  if (error)
    return (
      <div className="grid min-w-0 justify-items-start gap-3">
        <Alert variant="destructive" className="wrap-anywhere">
          {error.message}
        </Alert>
        <Button type="button" variant="outline" disabled={disabled} onClick={onRetry}>
          <RefreshCw data-icon="inline-start" /> Retry
        </Button>
      </div>
    );
  return (
    <div className="grid min-w-0 justify-items-center gap-4 py-10 text-center">
      <p className="max-w-sm text-sm text-muted-foreground">
        Clone needs the Git provider of this workspace.
      </p>
      {onConfigureGit ? (
        <Button type="button" variant="outline" disabled={disabled} onClick={onConfigureGit}>
          <FolderGit2 data-icon="inline-start" /> Set up Git provider
        </Button>
      ) : null}
    </div>
  );
}
