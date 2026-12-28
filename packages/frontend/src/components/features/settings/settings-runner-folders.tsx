import type { WorkspaceCheckout } from "@openducktor/contracts";
import { useSaveWorkspaceSetting } from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { FolderOpen } from "lucide-react";
import { type PropsWithChildren, useId, useState } from "react";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger, useDialogPresence } from "@/components/ui/dialog";
import { SettingsDialogForm } from "./settings-dialog-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type FolderProps = {
  runnerName: string;
  workspaceId: string;
  checkout: WorkspaceCheckout;
  disabled: boolean;
  unavailable?: string | undefined;
};

function FolderRow({ label, path, children }: PropsWithChildren<{ label: string; path: string }>) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
      <h4 className="text-sm font-medium">{label}</h4>
      <span
        title={path}
        className="col-span-2 row-start-2 select-text wrap-anywhere text-xs text-muted-foreground sm:col-span-1 sm:truncate sm:[direction:rtl] sm:[text-align:left]"
      >
        <bdi dir="ltr">{path}</bdi>
      </span>
      <div className="col-start-2 row-start-1 sm:row-span-2">{children}</div>
    </div>
  );
}

function WorktreeFolder({ workspaceId, runnerName, checkout, disabled, unavailable }: FolderProps) {
  const { runnerId, repoPath, configuredWorktreeBasePath, defaultWorktreeBasePath } = checkout;
  const [draft, setDraft] = useState<string | null>(null);
  const [browse, setBrowse] = useState(false);
  const pickerMounted = useDialogPresence(browse);
  const edit = useSaveWorkspaceSetting();
  const id = useId();
  const saved = configuredWorktreeBasePath ?? "";
  const value = draft?.trim() ?? "";
  const locked = disabled || edit.isPending;
  const setPath = (path: string | null) => {
    edit.reset();
    setDraft(path);
  };
  return (
    <FolderRow label="Worktree folder" path={saved || defaultWorktreeBasePath || "Default folder"}>
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!edit.isPending) setPath(open ? saved : null);
        }}
      >
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locked}
            className="max-sm:size-10"
            aria-label="Change worktree folder"
          >
            <FolderOpen /> <span className="max-sm:hidden">Change</span>
          </Button>
        </DialogTrigger>
        <SettingsDialogForm
          className="max-w-2xl"
          title="Change worktree folder"
          description={`Choose where ${runnerName} creates new worktrees.`}
          pending={edit.isPending}
          disabled={disabled}
          canSubmit={value !== saved}
          submitLabel="Save folder"
          error={unavailable ?? (edit.error ? checkoutSetupError(edit.error) : undefined)}
          onSubmit={() =>
            edit.mutate(
              {
                scope: { runnerId, workspaceId, repoPath },
                folders: { worktreeBasePath: value ? { type: "set", value } : { type: "clear" } },
              },
              { onSuccess: () => setDraft(null) },
            )
          }
        >
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={id}>Worktree folder</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={locked}
                onClick={() => setBrowse(true)}
              >
                <FolderOpen /> Browse
              </Button>
            </div>
            <Input
              id={id}
              value={draft ?? ""}
              placeholder={defaultWorktreeBasePath ?? "Default folder"}
              onChange={(event) => setPath(event.currentTarget.value)}
              aria-describedby={id + "-hint"}
              readOnly={locked}
              className="font-mono"
            />
            <p id={id + "-hint"} className="text-xs text-muted-foreground">
              Leave blank to use the default folder.
            </p>
          </div>
        </SettingsDialogForm>
        {pickerMounted && (
          <FolderPickerDialog
            runnerId={runnerId}
            open={browse}
            onOpenChange={setBrowse}
            title="Choose a worktree folder"
            description={`Choose a folder on ${runnerName}.`}
            confirmLabel="Use this folder"
            initialPath={value || undefined}
            requireGitRepo={false}
            onConfirm={async (path) => setPath(path)}
          />
        )}
      </Dialog>
    </FolderRow>
  );
}

export function RunnerFolders(props: FolderProps) {
  const {
    workspaceId,
    runnerName,
    checkout: { runnerId, repoPath },
    disabled,
  } = props;
  const [browse, setBrowse] = useState(false);
  const pickerMounted = useDialogPresence(browse);
  const edit = useSaveWorkspaceSetting();
  return (
    <>
      <FolderRow label="Repository folder" path={repoPath}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || edit.isPending}
          className="max-sm:size-10"
          aria-label="Change repository folder"
          onClick={() => setBrowse(true)}
        >
          <FolderOpen /> <span className="max-sm:hidden">Change</span>
        </Button>
        {pickerMounted && (
          <FolderPickerDialog
            runnerId={runnerId}
            open={browse}
            onOpenChange={setBrowse}
            title="Change repository folder"
            description={`Changing the folder on ${runnerName} clears its trust. Review the shared files when you open the new folder.`}
            confirmLabel="Change repository folder"
            initialPath={repoPath}
            requireGitRepo
            onConfirm={async (next) => {
              if (next === repoPath) return;
              try {
                await edit.mutateAsync({
                  scope: { runnerId, workspaceId, repoPath },
                  folders: { repoPath: next },
                });
              } catch (cause) {
                throw new Error(checkoutSetupError(cause), { cause });
              }
            }}
          />
        )}
      </FolderRow>
      <WorktreeFolder {...props} />
    </>
  );
}
