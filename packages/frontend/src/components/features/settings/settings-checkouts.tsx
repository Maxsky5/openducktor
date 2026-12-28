import {
  type WorkspaceRecord,
  type RepoGitConfig,
  type RunnerSummary,
} from "@openducktor/contracts";
import { repositoryCloneUrl, runnerWorkspaceKey } from "@openducktor/core";
import {
  checkoutSetupError,
  useAttachCheckout,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import { CloneRepositoryForm } from "@/components/features/repository/clone-repository-form";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";

type Props = {
  machine: RunnerChoice;
  workspace: WorkspaceRecord;
  git: RepoGitConfig | undefined;
  disabled: boolean;
};

export function SettingsCheckouts({ machine, workspace, git, disabled }: Props) {
  const { runner, ready, options } = machine;
  const attached = workspace.checkouts.some((row) => row.runnerId === runner?.runnerId);
  return (
    <section className="grid gap-3 p-4">
      <h3 className="text-sm font-semibold">Checkouts</h3>
      <ul className="grid gap-2">
        {workspace.checkouts.map(({ runnerId, checkout }) => {
          const owner = options.find((row) => row.runnerId === runnerId);
          return (
            <li key={runnerId} className="grid min-w-0 gap-1">
              {owner ? (
                <RunnerStatus runner={owner} />
              ) : (
                <span className="text-xs">Runner {runnerId} unavailable</span>
              )}
              <span className="break-all font-mono text-xs">
                {checkout?.repoPath ?? "Folder unavailable"}
              </span>
            </li>
          );
        })}
      </ul>
      {runner && ready && !attached ? (
        <AttachCheckout
          key={runnerWorkspaceKey({
            workspaceId: workspace.workspaceId,
            runnerId: runner.runnerId,
          })}
          runner={runner}
          workspaceId={workspace.workspaceId}
          disabled={disabled}
          git={git}
        />
      ) : null}
    </section>
  );
}

function AttachCheckout({
  runner,
  workspaceId,
  disabled,
  git,
}: Pick<Props, "git" | "disabled"> & { runner: RunnerSummary; workspaceId: string }) {
  const attach = useAttachCheckout();
  const [browse, setBrowse] = useState(false);
  const repository = git && repositoryCloneUrl(git);
  const { runnerId } = runner;
  const cloning = attach.isPending && attach.variables.source.kind === "clone";
  return (
    <div className="grid justify-items-start gap-3 rounded-lg border border-border p-3">
      <p className="text-sm">
        Attach a checkout on <strong>{runner.displayName}</strong>. This saves the folder
        immediately. Review trust separately for each checkout.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={disabled || attach.isPending}
        onClick={() => setBrowse(true)}
      >
        {attach.isPending && !cloning ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}{" "}
        Attach existing folder
      </Button>
      {browse ? (
        <FolderPickerDialog
          runnerId={runnerId}
          open
          onOpenChange={setBrowse}
          title="Attach existing folder"
          description={`Select the Git repository on ${runner.displayName}.`}
          confirmLabel="Attach this folder"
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
        <p className="text-xs text-muted-foreground">
          To clone this workspace, configure the repository in Git provider settings and save it
          first.
        </p>
      )}
    </div>
  );
}
