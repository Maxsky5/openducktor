// The Workspace and Folders groups at the top of the Configuration section of a repository in
// Settings, from settings-repository-configuration-section.tsx, settings-workspace-tile-card.tsx,
// and settings-workspace-tile-color-picker.tsx in packages/frontend/src/components/features/
// settings. The Branches group stays under the bottom edge of the scene. The workspace has no letters of its own and no color, so the tile is neutral.
import { ChevronsUpDown, Copy, FolderOpen } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the groups and the fields. */
export const IDENTITY_TEXT = {
  workspaceGroup: "Workspace",
  name: "Name",
  tileLetters: "Tile letters",
  tileColor: "Tile color",
  noColor: "No color",
  id: "ID",
  idHint: "Agents and MCP clients use this ID. You cannot change it.",
  foldersGroup: "Folders",
  repositoryFolder: "Repository folder",
  changeFolder: "Change folder",
  worktreeFolder: "Worktree folder",
  chooseFolder: "Choose folder",
  worktreeFolderHint: "Leave it blank to use the default folder.",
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
  workspaceId: string;
  workspaceName: string;
  /** The letters that the tile shows. */
  initials: string;
  repositoryPath: string;
  /** The default worktree folder, which the Worktree folder field shows as its placeholder. */
  defaultWorktreePath: string;
};

/** ConfigurationGroup: an h3 in text-sm font-semibold over its fields, with a line above it. */
function Group({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="repo-cfg-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** A field: grid gap-2, with the Label over its control and the hint under it. */
function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="repo-cfg-field">
      <b>{label}</b>
      {children}
      {hint ? <p className="repo-cfg-hint">{hint}</p> : null}
    </div>
  );
}

export function RepositoryConfiguration({
  workspaceId,
  workspaceName,
  initials,
  repositoryPath,
  defaultWorktreePath,
}: RepositoryConfigurationProps): ReactElement {
  return (
    <div className="repo-cfg-section">
      <Group title={IDENTITY_TEXT.workspaceGroup}>
        <Field label={IDENTITY_TEXT.name}>
          <span className="repo-cfg-row">
            <span className="repo-cfg-tile">{initials}</span>
            <Input placeholder="" value={workspaceName} />
          </span>
        </Field>
        <div className="repo-cfg-pair">
          <Field label={IDENTITY_TEXT.tileLetters}>
            <Input placeholder={initials} />
          </Field>
          <Field label={IDENTITY_TEXT.tileColor}>
            <span className="repo-cfg-select">
              <span className="repo-cfg-tile repo-cfg-tile-xs">{initials}</span>
              <span>{IDENTITY_TEXT.noColor}</span>
              <ChevronsUpDown />
            </span>
          </Field>
        </div>
        <Field label={IDENTITY_TEXT.id} hint={IDENTITY_TEXT.idHint}>
          <span className="repo-cfg-row">
            <Input placeholder="" value={workspaceId} className="repo-cfg-read-only" />
            <Button variant="outline" size="icon" className="repo-cfg-square">
              <Copy />
            </Button>
          </span>
        </Field>
      </Group>

      <Group title={IDENTITY_TEXT.foldersGroup}>
        <Field label={IDENTITY_TEXT.repositoryFolder}>
          <span className="repo-cfg-row">
            <Input placeholder="" value={repositoryPath} className="repo-cfg-read-only" />
            <Button variant="outline" className="repo-cfg-folder">
              <FolderOpen />
              {IDENTITY_TEXT.changeFolder}
            </Button>
          </span>
        </Field>
        <Field label={IDENTITY_TEXT.worktreeFolder} hint={IDENTITY_TEXT.worktreeFolderHint}>
          <span className="repo-cfg-row">
            <Input placeholder={defaultWorktreePath} />
            <Button variant="outline" className="repo-cfg-folder">
              <FolderOpen />
              {IDENTITY_TEXT.chooseFolder}
            </Button>
          </span>
        </Field>
      </Group>
    </div>
  );
}
