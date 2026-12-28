import {
  hasRepositoryTrustSettings,
  useRunnerFolderSettings,
} from "@openducktor/frontend-core/queries/checkout-review";
import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { repositoryCloneUrl } from "@openducktor/core";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  checkoutSetupError,
  useAttachCheckout,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { repositoriesForRunner } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import { useState } from "react";
import { CloneRepositoryForm } from "@/components/features/repository/clone-repository-form";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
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
  return (
    <section className="@container grid min-w-0 gap-3">
      <h3 className="text-sm font-semibold">Repositories</h3>
      {!entries.length ? (
        <p className="text-sm text-muted-foreground">No open repositories.</p>
      ) : (
        <ul className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {entries.map(({ workspace, linked, folder }) => {
            const { workspaceName, workspaceId } = workspace;
            const available = online && (!linked || folder !== null);
            const canEdit = runner.status !== "revoked" && (linked || available);
            return (
              <li key={workspaceId} className="relative flex min-w-0 items-center gap-3 px-4 py-3">
                <WorkspaceTile workspace={workspace} size="md" className="shrink-0" />
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="truncate text-sm font-medium">{workspaceName}</span>
                  {folder ? (
                    <span
                      className="max-w-sm truncate @max-[25rem]:hidden text-xs text-muted-foreground [direction:rtl] [text-align:left]"
                      title={folder.repoPath}
                    >
                      <bdi dir="ltr">{folder.repoPath}</bdi>
                    </span>
                  ) : linked && online ? (
                    <span className="text-xs text-muted-foreground">Folder unavailable</span>
                  ) : null}
                </span>
                <Dialog>
                  <DialogTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={
                        linked
                          ? "@max-[25rem]:-mr-3 @max-[25rem]:size-10 @max-[25rem]:border-transparent @max-[25rem]:bg-transparent @max-[25rem]:p-0 @max-[25rem]:shadow-none @max-[25rem]:after:absolute @max-[25rem]:after:inset-0"
                          : undefined
                      }
                      aria-label={`${linked ? "Configure" : "Set up"} ${workspaceName}`}
                      disabled={!available || settings.saving}
                    >
                      {linked ? (
                        <>
                          <Settings2 className="@max-[25rem]:hidden" />
                          <span className="@max-[25rem]:sr-only">Configure</span>
                          <ChevronRight className="hidden text-muted-foreground @max-[25rem]:block" />
                        </>
                      ) : (
                        <>
                          <FolderPlus /> Set up
                        </>
                      )}
                    </Button>
                  </DialogTrigger>
                  {canEdit && (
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
                        {linked ? (
                          <RunnerRepository
                            runner={runner}
                            workspace={workspace}
                            disabled={settings.saving}
                          />
                        ) : (
                          <AddRepository
                            runner={runner}
                            workspace={workspace}
                            settings={settings}
                          />
                        )}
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
              </li>
            );
          })}
        </ul>
      )}
    </section>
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
  const settings = useRunnerFolderSettings(workspace, runner);
  const { folder, unavailable } = settings;
  if (!folder) return null;
  const locked = disabled || !!unavailable;
  return (
    <div key={folder.repoPath} className="grid min-w-0 gap-4">
      <RunnerFolders
        checkout={folder}
        workspaceId={workspace.workspaceId}
        runnerName={runner.displayName}
        disabled={locked}
        unavailable={unavailable}
      />
      <FolderSettings
        settings={settings}
        workspaceName={workspace.workspaceName}
        runnerName={runner.displayName}
        disabled={locked}
      />
    </div>
  );
}

function FolderSettings({
  settings,
  workspaceName,
  runnerName,
  disabled,
}: {
  settings: ReturnType<typeof useRunnerFolderSettings>;
  workspaceName: string;
  runnerName: string;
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
  if (!review) {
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
          workspaceName={workspaceName}
          review={review}
          disabled={disabled || read.isFetching}
        />
      )}
      <SettingsCheckoutOverrides
        workspaceId={scope.workspaceId}
        runnerName={runnerName}
        review={review}
        disabled={disabled || read.isFetching}
        unavailable={unavailable}
      />
    </>
  );
}

function AddRepository({ runner, settings, workspace }: Props & { workspace: WorkspaceRecord }) {
  const { workspaceId } = workspace;
  const disabled = settings.saving;
  const attach = useAttachCheckout();
  const [browse, setBrowse] = useState(false);
  const config = useQuery(repoConfigQueryOptions(workspaceId, null));
  const repository = config.data && repositoryCloneUrl(config.data.git);
  const { runnerId } = runner;
  const cloning = attach.isPending && attach.variables.source.kind === "clone";
  return (
    <div className="grid min-w-0 justify-items-start gap-3">
      <div className="flex w-full min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-start max-sm:[&>button]:w-full">
        <Button
          type="button"
          disabled={disabled || attach.isPending}
          onClick={() => setBrowse(true)}
        >
          {attach.isPending && !cloning ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <FolderOpen />
          )}{" "}
          Choose folder
        </Button>
        {browse ? (
          <FolderPickerDialog
            runnerId={runnerId}
            open
            onOpenChange={setBrowse}
            title={`Add ${workspace.workspaceName} to ${runner.displayName}`}
            description={`Select the Git repository on ${runner.displayName}.`}
            confirmLabel="Use this folder"
            requireGitRepo
            onConfirm={async (repoPath) => {
              try {
                await attach.mutateAsync({
                  runnerId,
                  workspaceId,
                  source: { kind: "folder", repoPath },
                });
              } catch (cause) {
                throw new Error(checkoutSetupError(cause), { cause });
              }
            }}
          />
        ) : null}
        {repository ? (
          <CloneRepositoryForm
            runner={runner}
            repository={repository}
            pending={cloning}
            disabled={disabled || attach.isPending}
            onClone={async (_, destination) => {
              await attach.mutateAsync({
                workspaceId,
                runnerId,
                source: { kind: "clone", destination },
              });
            }}
          />
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={disabled || attach.isPending || config.isPending || config.isError}
            onClick={() => settings.onConfigureGit(workspaceId)}
          >
            <FolderGit2 /> Set up Git to clone
          </Button>
        )}
      </div>
      {config.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {config.error.message}
          <Button type="button" size="sm" variant="outline" onClick={() => void config.refetch()}>
            <RefreshCw /> Retry
          </Button>
        </div>
      )}
    </div>
  );
}
