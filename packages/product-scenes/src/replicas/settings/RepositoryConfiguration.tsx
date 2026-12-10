// The Configuration section of a repository in Settings: the Workspace card of
// settings-repository-configuration-section.tsx, the Workspace tile card of
// settings-workspace-tile-card.tsx, and the field of WorkspaceTileColorPicker of
// settings-workspace-tile-color-picker.tsx in packages/frontend/src/components/features/settings.
// The workspace has no letters of its own and no color, so the tile is neutral.
import { ChevronsUpDown, Copy, FolderOpen } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the cards and their rows. */
export const IDENTITY_TEXT = {
  workspaceTitle: "Workspace",
  workspaceName: "Workspace name",
  workspaceNameHint: "The name shows in the workspace rail, the sidebar, and session lists.",
  workspaceId: "Workspace ID",
  workspaceIdHint: "Agents and MCP clients use this ID. You cannot change it.",
  repositoryFolder: "Repository folder",
  repositoryFolderHint: "Change it if you moved the repository.",
  tileTitle: "Workspace tile",
  preview: "Preview",
  previewHint: "The tile shows next to the workspace name in the app.",
  letters: "Letters",
  lettersHint: "Up to 3 characters. Leave it blank to use letters from the name.",
  color: "Color",
  colorHint: "A color helps you find this workspace faster.",
  noColor: "No color",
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
  /** The letters that the tile and the letters placeholder show. */
  initials: string;
  repositoryPath: string;
};

/** SettingsCard: a heading over a bordered card of rows. */
function Card({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="repo-cfg-group">
      <b className="repo-cfg-heading">{title}</b>
      <div className="repo-cfg-card">{children}</div>
    </section>
  );
}

/** SettingsCardRow: the label and the description on the left, the control on the right. */
function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="repo-cfg-row">
      <div className="repo-cfg-text">
        <b>{label}</b>
        <p>{hint}</p>
      </div>
      <div className="repo-cfg-control">{children}</div>
    </div>
  );
}

export function RepositoryConfiguration({
  workspaceId,
  workspaceName,
  initials,
  repositoryPath,
}: RepositoryConfigurationProps): ReactElement {
  return (
    <div className="repo-cfg-section">
      <Card title={IDENTITY_TEXT.workspaceTitle}>
        <Row label={IDENTITY_TEXT.workspaceName} hint={IDENTITY_TEXT.workspaceNameHint}>
          <Input placeholder="" value={workspaceName} />
        </Row>
        <Row label={IDENTITY_TEXT.workspaceId} hint={IDENTITY_TEXT.workspaceIdHint}>
          <span className="repo-cfg-inline">
            <Input
              placeholder=""
              value={workspaceId}
              className="repo-cfg-read-only repo-cfg-mono repo-cfg-grow"
            />
            <Button variant="outline" size="icon" className="repo-cfg-square">
              <Copy />
            </Button>
          </span>
        </Row>
        <Row label={IDENTITY_TEXT.repositoryFolder} hint={IDENTITY_TEXT.repositoryFolderHint}>
          <span className="repo-cfg-inline">
            <span className="repo-cfg-path" dir="rtl">
              <bdi>{repositoryPath}</bdi>
            </span>
            <Button variant="outline" size="icon" className="repo-cfg-square">
              <FolderOpen />
            </Button>
          </span>
        </Row>
      </Card>

      <Card title={IDENTITY_TEXT.tileTitle}>
        <Row label={IDENTITY_TEXT.preview} hint={IDENTITY_TEXT.previewHint}>
          <span className="repo-cfg-preview">
            <span className="repo-cfg-tile">{initials}</span>
            <b>{workspaceName}</b>
          </span>
        </Row>
        <Row label={IDENTITY_TEXT.letters} hint={IDENTITY_TEXT.lettersHint}>
          <Input placeholder={initials} />
        </Row>
        <Row label={IDENTITY_TEXT.color} hint={IDENTITY_TEXT.colorHint}>
          <span className="repo-cfg-select">
            <span className="repo-cfg-tile repo-cfg-tile-xs">{initials}</span>
            <span className="repo-cfg-grow">{IDENTITY_TEXT.noColor}</span>
            <ChevronsUpDown />
          </span>
        </Row>
      </Card>
    </div>
  );
}
