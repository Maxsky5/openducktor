// The Workspace and Folders groups at the top of the Configuration section of a repository in
// Settings, from settings-repository-configuration-section.tsx, settings-workspace-tile-fields.tsx,
// and settings-workspace-tile-color-picker.tsx in packages/frontend/src/components/features/
// settings. The Branches group stays under the bottom edge of the scene. The workspace has no letters of its own and no color, so the tile is neutral.
import { ChevronsUpDown, Copy, FolderOpen } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the groups and the fields. */
export const CONFIGURATION_TEXT = {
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
      <Group title={CONFIGURATION_TEXT.workspaceGroup}>
        <Field label={CONFIGURATION_TEXT.name}>
          <span className="repo-cfg-row">
            <span className="repo-cfg-tile">{initials}</span>
            <Input placeholder="" value={workspaceName} />
          </span>
        </Field>
        <div className="repo-cfg-pair">
          <Field label={CONFIGURATION_TEXT.tileLetters}>
            <Input placeholder={initials} />
          </Field>
          <Field label={CONFIGURATION_TEXT.tileColor}>
            <span className="repo-cfg-select">
              <span className="repo-cfg-tile repo-cfg-tile-xs">{initials}</span>
              <span>{CONFIGURATION_TEXT.noColor}</span>
              <ChevronsUpDown />
            </span>
          </Field>
        </div>
        <Field label={CONFIGURATION_TEXT.id} hint={CONFIGURATION_TEXT.idHint}>
          <span className="repo-cfg-row">
            <Input placeholder="" value={workspaceId} className="repo-cfg-read-only" />
            <Button variant="outline" size="icon" className="repo-cfg-square">
              <Copy />
            </Button>
          </span>
        </Field>
      </Group>

      <Group title={CONFIGURATION_TEXT.foldersGroup}>
        <Field label={CONFIGURATION_TEXT.repositoryFolder}>
          <span className="repo-cfg-row">
            <Input placeholder="" value={repositoryPath} className="repo-cfg-read-only" />
            <Button variant="outline" className="repo-cfg-folder">
              <FolderOpen />
              {CONFIGURATION_TEXT.changeFolder}
            </Button>
          </span>
        </Field>
        <Field
          label={CONFIGURATION_TEXT.worktreeFolder}
          hint={CONFIGURATION_TEXT.worktreeFolderHint}
        >
          <span className="repo-cfg-row">
            <Input placeholder={defaultWorktreePath} />
            <Button variant="outline" className="repo-cfg-folder">
              <FolderOpen />
              {CONFIGURATION_TEXT.chooseFolder}
            </Button>
          </span>
        </Field>
      </Group>
    </div>
  );
}
