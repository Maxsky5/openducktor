// The Workspace and Branches groups of settings-repository-configuration-section.tsx.
// Fieldnotes uses its initials and the neutral tile color.
import { ChevronsUpDown, Copy, FolderGit2, GitBranch } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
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
  branchesGroup: "Branches",
  branchPrefix: "Branch prefix",
  targetBranch: "Default target branch",
  share: "Save in repository",
  autoUpdate: "Update the default target branch automatically",
  autoUpdateHint:
    "Adds new remote commits to the repository folder. A folder with local work does not change. Git hooks run.",
} as const;

type RepositoryConfigurationProps = {
  workspaceId: string;
  workspaceName: string;
  /** The letters that the tile shows. */
  initials: string;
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
  shared,
  children,
}: {
  label: string;
  hint?: string;
  shared?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="repo-cfg-field">
      <b>
        {label}
        {shared && (
          <span className="repo-cfg-share">
            <FolderGit2 />
            {CONFIGURATION_TEXT.share}
          </span>
        )}
      </b>
      {children}
      {hint ? <p className="repo-cfg-hint">{hint}</p> : null}
    </div>
  );
}

export function RepositoryConfiguration({
  workspaceId,
  workspaceName,
  initials,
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
            <Button variant="ghost" size="icon" className="repo-cfg-square">
              <Copy />
            </Button>
          </span>
        </Field>
      </Group>

      <Group title={CONFIGURATION_TEXT.branchesGroup}>
        <div className="repo-cfg-pair">
          <Field label={CONFIGURATION_TEXT.branchPrefix} shared>
            <Input placeholder="" value="odt" />
          </Field>
          <Field label={CONFIGURATION_TEXT.targetBranch} shared>
            <span className="repo-cfg-select">
              <GitBranch />
              <span>main</span>
              <ChevronsUpDown />
            </span>
          </Field>
        </div>
        <div className="repo-cfg-card">
          <div>
            <b>{CONFIGURATION_TEXT.autoUpdate}</b>
            <p className="repo-cfg-hint">{CONFIGURATION_TEXT.autoUpdateHint}</p>
          </div>
          <Switch />
        </div>
      </Group>
    </div>
  );
}
