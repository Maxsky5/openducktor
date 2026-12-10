// The Configuration section of a repository in Settings: RepositoryWorkspaceSection of
// settings-repository-configuration-section.tsx, WorkspaceTileFields of
// settings-workspace-tile-fields.tsx, and WorkspaceTileColorPicker of
// settings-workspace-tile-color-picker.tsx in packages/frontend/src/components/features/settings.
// The workspace has no letters of its own and the automatic tile color, so Automatic is selected.
import { Copy, FolderOpen } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the fields and the color picker. */
export const IDENTITY_TEXT = {
  workspaceName: "Workspace name",
  workspaceIdHint: "Agents and MCP clients use this ID.",
  repositoryFolder: "Repository folder",
  changeFolder: "Change folder",
  repositoryFolderHint:
    "Use a different Git repository folder if this workspace has moved on disk.",
  tileLetters: "Tile letters",
  tileLettersHint: "Up to 3. Leave it blank to use the initials.",
  tileColor: "Tile color",
  automatic: "Automatic",
  custom: "Custom",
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
  /** The initials that the tile and the letters placeholder show. */
  initials: string;
  repositoryPath: string;
};

export function RepositoryConfiguration({
  workspaceId,
  workspaceName,
  initials,
  repositoryPath,
}: RepositoryConfigurationProps): ReactElement {
  return (
    <div className="repo-cfg-section">
      <div className="repo-cfg-field">
        <b>{IDENTITY_TEXT.workspaceName}</b>
        <span className="repo-cfg-row repo-cfg-name-row">
          <span className="repo-cfg-tile">{initials}</span>
          <Input placeholder="" value={workspaceName} className="repo-cfg-grow" />
        </span>
        <span className="repo-cfg-id">
          <span>
            ID <code>{workspaceId}</code>
          </span>
          <Button variant="outline" size="icon" className="repo-cfg-copy">
            <Copy />
          </Button>
          <span>{IDENTITY_TEXT.workspaceIdHint}</span>
        </span>
      </div>

      <div className="repo-cfg-field">
        <b>{IDENTITY_TEXT.repositoryFolder}</b>
        <span className="repo-cfg-row">
          <Input
            placeholder=""
            value={repositoryPath}
            className="repo-cfg-read-only repo-cfg-grow"
          />
          <Button variant="outline">
            <FolderOpen />
            {IDENTITY_TEXT.changeFolder}
          </Button>
        </span>
        <p className="repo-cfg-hint">{IDENTITY_TEXT.repositoryFolderHint}</p>
      </div>

      <div className="repo-cfg-tile-fields">
        <div className="repo-cfg-tile-row">
          <b>{IDENTITY_TEXT.tileLetters}</b>
          <span className="repo-cfg-row repo-cfg-letters-row">
            <Input placeholder={initials} className="repo-cfg-letters" />
            <span className="repo-cfg-hint">{IDENTITY_TEXT.tileLettersHint}</span>
          </span>
        </div>
        <div className="repo-cfg-tile-row">
          <b>{IDENTITY_TEXT.tileColor}</b>
          <span className="repo-cfg-colors">
            <span className="repo-cfg-pill" data-selected="">
              {IDENTITY_TEXT.automatic}
            </span>
            {TILE_PALETTE.map((hex) => (
              <span className="repo-cfg-dot" key={hex} style={{ backgroundColor: hex }} />
            ))}
            <span className="repo-cfg-pill repo-cfg-custom">
              <span className="repo-cfg-spectrum" />
              {IDENTITY_TEXT.custom}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
