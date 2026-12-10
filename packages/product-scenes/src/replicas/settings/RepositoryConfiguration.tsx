// The top of the Configuration section of a repository in Settings: the Workspace name with its
// tile, the Repository folder, the Worktree folder, and the branch fields of
// settings-repository-configuration-section.tsx in packages/frontend/src/components/features/
// settings, with the RepositoryControl of repository-control.tsx and DefaultTargetBranchField of
// default-target-branch-field.tsx in packages/frontend/src/components/features/repository. The
// fields below them stay under the bottom edge of the scene. The workspace has no letters of its own and no color, so the
// tile is neutral.
import { ChevronsUpDown, FolderGit2, FolderOpen, GitBranch } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the fields. */
export const IDENTITY_TEXT = {
  workspaceName: "Workspace name",
  repositoryFolder: "Repository folder",
  changeFolder: "Change folder",
  worktreeFolder: "Worktree folder",
  worktreeFolderHint: "Leave it blank to use the default folder.",
  chooseFolder: "Choose folder",
  branchPrefix: "Branch prefix",
  targetBranch: "Default target branch",
  saveInRepository: "Save in repository",
} as const;

/** The swatches of WORKSPACE_TILE_PALETTE in workspace-tile-appearance.ts, in their order. */
export const TILE_PALETTE = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#22c55e",
  "#14b8a6",
  "#0ea5e9",
  "#3b82f6",
  "#7c3aed",
  "#d946ef",
  "#64748b",
] as const;

type RepositoryConfigurationProps = {
  workspaceName: string;
  /** The letters that the tile shows. */
  initials: string;
  repositoryPath: string;
  /** The default worktree folder, which the Worktree folder field shows as its placeholder. */
  defaultWorktreePath: string;
  /** The default target branch, such as origin/main. */
  targetBranch: string;
};

/** A label row with the RepositoryControl of a setting that is only on this host. */
function SharedLabel({ label }: { label: string }): ReactElement {
  return (
    <span className="repo-cfg-label-row">
      <b>{label}</b>
      <span className="repo-cfg-save">
        <FolderGit2 />
        {IDENTITY_TEXT.saveInRepository}
      </span>
    </span>
  );
}

/** A field: grid gap-2, with the Label over its control. */
function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="repo-cfg-field">
      <b>{label}</b>
      {children}
    </div>
  );
}

/** A path field with its folder button: grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]. */
function PathRow({ children }: { children: ReactNode }): ReactElement {
  return <span className="repo-cfg-path-row">{children}</span>;
}

export function RepositoryConfiguration({
  workspaceName,
  initials,
  repositoryPath,
  defaultWorktreePath,
  targetBranch,
}: RepositoryConfigurationProps): ReactElement {
  return (
    <div className="repo-cfg-section">
      <Field label={IDENTITY_TEXT.workspaceName}>
        <span className="repo-cfg-name-row">
          <span className="repo-cfg-tile">{initials}</span>
          <Input placeholder="" value={workspaceName} />
        </span>
      </Field>

      <Field label={IDENTITY_TEXT.repositoryFolder}>
        <PathRow>
          <Input placeholder="" value={repositoryPath} className="repo-cfg-read-only" />
          <Button variant="outline">
            <FolderOpen />
            {IDENTITY_TEXT.changeFolder}
          </Button>
        </PathRow>
      </Field>

      <Field label={IDENTITY_TEXT.worktreeFolder}>
        <p className="repo-cfg-hint">{IDENTITY_TEXT.worktreeFolderHint}</p>
        <PathRow>
          <Input placeholder={defaultWorktreePath} />
          <Button variant="outline">
            <FolderOpen />
            {IDENTITY_TEXT.chooseFolder}
          </Button>
        </PathRow>
      </Field>

      <div className="repo-cfg-pair">
        <div className="repo-cfg-field">
          <SharedLabel label={IDENTITY_TEXT.branchPrefix} />
          <Input placeholder="" value="odt" />
        </div>
        <div className="repo-cfg-field">
          <SharedLabel label={IDENTITY_TEXT.targetBranch} />
          <span className="repo-cfg-select">
            <GitBranch />
            <span>{targetBranch}</span>
            <ChevronsUpDown />
          </span>
        </div>
      </div>
    </div>
  );
}
