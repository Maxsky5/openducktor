import type { WorkspaceCheckout } from "@openducktor/contracts";
import { useSaveWorkspaceSetting } from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useState } from "react";
import { Button } from "@/ui/button";
import type { IconName } from "@/ui/icon";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { SettingsIconTile, SettingsRow } from "@/ui/settings-layout";
import { Text } from "@/ui/text";
import { EditorSheet } from "./editor-sheet";
import { RunnerFolderField } from "./runner-folder-field";
import { RunnerFolderPicker } from "./runner-folder-picker";

type FolderProps = {
  workspaceId: string;
  checkout: WorkspaceCheckout;
  disabled: boolean;
};

function FolderRow({
  title,
  icon,
  path,
  disabled,
  onChange,
}: {
  title: string;
  icon: IconName;
  path: string;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <SettingsRow
      title={title}
      leading={<SettingsIconTile icon={icon} />}
      detail={
        <Text variant="monoSmall" tone="tertiary" numberOfLines={1} ellipsizeMode="head">
          {path}
        </Text>
      }
      trailing={
        <Button
          label="Change"
          accessibilityLabel={`Change ${title.toLowerCase()}`}
          icon="folder-open"
          size="sm"
          variant="outline"
          command
          disabled={disabled}
          onPress={() => {
            blurFocusedField();
            onChange();
          }}
        />
      }
    />
  );
}

/** The repository folder of a workspace on a runner. A runner that is not online can hide it. */
export function RepositoryFolder({
  checkout,
  ...props
}: Omit<FolderProps, "checkout"> & { checkout: WorkspaceCheckout | null }) {
  return checkout ? (
    <LinkedRepositoryFolder {...props} checkout={checkout} />
  ) : (
    <SettingsRow
      title="Repository folder"
      leading={<SettingsIconTile icon="folder-git" />}
      description="Folder unavailable"
    />
  );
}

function LinkedRepositoryFolder({ workspaceId, checkout, disabled }: FolderProps) {
  const { runnerId, repoPath } = checkout;
  const [browse, setBrowse] = useState(false);
  const edit = useSaveWorkspaceSetting();
  const close = () => setBrowse(false);
  return (
    <>
      <FolderRow
        title="Repository folder"
        icon="folder-git"
        path={repoPath}
        disabled={disabled}
        onChange={() => {
          edit.reset();
          setBrowse(true);
        }}
      />
      <RunnerFolderPicker
        visible={browse}
        runnerId={runnerId}
        title="Change repository folder"
        description="A new folder clears the trust of the repository. Review its shared files when you open it."
        confirmLabel="Change folder"
        initialPath={repoPath}
        requireGitRepo
        pending={edit.isPending}
        error={edit.error && checkoutSetupError(edit.error)}
        onClose={close}
        onSelect={(next) => {
          if (next === repoPath) close();
          else
            edit.mutate(
              { scope: { runnerId, workspaceId, repoPath }, folders: { repoPath: next } },
              { onSuccess: close },
            );
        }}
      />
    </>
  );
}

/** The folder that gets the new worktrees of a workspace on a runner. */
export function WorktreeFolder({ workspaceId, checkout, disabled }: FolderProps) {
  const { runnerId, repoPath, configuredWorktreeBasePath, defaultWorktreeBasePath } = checkout;
  const [draft, setDraft] = useState<string | null>(null);
  const edit = useSaveWorkspaceSetting();
  const saved = configuredWorktreeBasePath ?? "";
  const value = draft?.trim() ?? "";
  const setPath = (path: string | null) => {
    edit.reset();
    setDraft(path);
  };
  return (
    <>
      <FolderRow
        title="Worktree folder"
        icon="folder-open"
        path={saved || defaultWorktreeBasePath || "Default folder"}
        disabled={disabled}
        onChange={() => setPath(saved)}
      />
      <EditorSheet
        visible={draft !== null}
        title="Change worktree folder"
        description="New worktrees go to this folder."
        saving={edit.isPending}
        saveLabel="Save folder"
        error={edit.error && checkoutSetupError(edit.error)}
        onSave={
          disabled || value === saved
            ? null
            : () =>
                edit.mutate(
                  {
                    scope: { runnerId, workspaceId, repoPath },
                    folders: {
                      worktreeBasePath: value ? { type: "set", value } : { type: "clear" },
                    },
                  },
                  { onSuccess: () => setDraft(null) },
                )
        }
        onCancel={() => setPath(null)}
      >
        <RunnerFolderField
          runnerId={runnerId}
          label="Worktree folder"
          value={draft ?? ""}
          onChange={setPath}
          placeholder={defaultWorktreeBasePath ?? "Default folder"}
          hint="Leave blank to use the default folder."
          confirmLabel="Use this folder"
          requireGitRepo={false}
          initialPath={value || undefined}
          disabled={disabled || edit.isPending}
        />
      </EditorSheet>
    </>
  );
}
