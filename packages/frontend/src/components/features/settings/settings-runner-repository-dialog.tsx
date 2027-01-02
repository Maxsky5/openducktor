import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import {
  hasRepositoryTrustSettings,
  useRunnerFolderSettings,
} from "@openducktor/frontend-core/queries/checkout-review";
import { useRunnerName } from "@openducktor/frontend-core/queries/runners";
import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { RefreshCw, X } from "lucide-react";
import type { PropsWithChildren } from "react";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogTrigger,
} from "@/components/ui/dialog";
import { RunnerRepositoryTrust } from "./repository-sharing/repository-sharing-scope";
import { SettingsCheckoutOverrides } from "./settings-checkout-overrides";
import { RunnerFolders } from "./settings-runner-folders";

/** The Configure button of a linked repository, with the settings that its runner keeps. */
export function RunnerRepositoryDialog({
  runner,
  workspace,
  disabled,
  className,
  children,
}: PropsWithChildren<{
  runner: RunnerSummary;
  workspace: WorkspaceRecord;
  disabled: boolean;
  className?: string;
}>) {
  const { workspaceName } = workspace;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={className}
          aria-label={`Configure ${workspaceName}`}
          disabled={disabled}
        >
          {children}
        </Button>
      </DialogTrigger>
      {runner.status !== "revoked" && (
        <DialogContent closeButton={null} className="gap-0 overflow-hidden p-0">
          <DialogHeader className="flex-row items-center gap-3 border-b border-border p-4 sm:px-5">
            <WorkspaceTile workspace={workspace} size="md" className="shrink-0" />
            <div className="grid min-w-0 gap-1.5">
              <DialogTitle className="wrap-anywhere">{workspaceName}</DialogTitle>
              <DialogDescription className="flex">
                <RunnerStatus runner={runner} compact expanded />
              </DialogDescription>
            </div>
          </DialogHeader>
          <DialogBody className="overflow-y-auto p-4 sm:px-5">
            <RunnerRepository runner={runner} workspace={workspace} disabled={disabled} />
          </DialogBody>
          <DialogFooter className="mt-0 flex-row border-t border-border p-4 sm:px-5">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                <X /> Close
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

function RunnerRepository({
  runner,
  workspace,
  disabled,
}: {
  runner: RunnerSummary;
  workspace: WorkspaceRecord;
  disabled: boolean;
}) {
  const runnerName = useRunnerName(runner);
  const settings = useRunnerFolderSettings(workspace, runner);
  // The workspace actions decide the buttons of each action row, so both reads start together.
  const workspaceConfig = useQuery(repoConfigQueryOptions(workspace.workspaceId, null));
  const { folder, unavailable } = settings;
  if (!folder) return null;
  const locked = disabled || !!unavailable;
  return (
    <div key={folder.repoPath} className="grid min-w-0 gap-4">
      <RunnerFolders
        checkout={folder}
        workspaceId={workspace.workspaceId}
        disabled={locked}
        unavailable={unavailable}
      />
      <FolderSettings
        settings={settings}
        readingWorkspace={workspaceConfig.isPending}
        workspace={workspace}
        runnerName={runnerName}
        disabled={locked}
      />
    </div>
  );
}

function FolderSettings({
  settings,
  readingWorkspace,
  workspace,
  runnerName,
  disabled,
}: {
  settings: ReturnType<typeof useRunnerFolderSettings>;
  readingWorkspace: boolean;
  workspace: WorkspaceRecord;
  runnerName: string | undefined;
  disabled: boolean;
}) {
  const { scope, read, unavailable } = settings;
  if (!scope) return null;
  if (read.error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
        {read.error.message}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void read.refetch()}
        >
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  const review = read.data;
  if (!review || readingWorkspace) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {unavailable ?? "Reading repository settings…"}
      </p>
    );
  }
  return (
    <>
      {!unavailable && hasRepositoryTrustSettings(review) && (
        <RunnerRepositoryTrust
          scope={scope}
          workspaceName={workspace.workspaceName}
          review={review}
          disabled={disabled || read.isFetching}
        />
      )}
      <SettingsCheckoutOverrides
        workspace={workspace}
        runnerName={runnerName}
        review={review}
        disabled={disabled || read.isFetching}
        unavailable={unavailable}
      />
    </>
  );
}
