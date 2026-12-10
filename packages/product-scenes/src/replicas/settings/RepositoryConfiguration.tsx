// The Configuration section of a repository in Settings: the Workspace card of
// settings-repository-configuration-section.tsx, and the Workspace tile card of
// settings-workspace-tile-card.tsx with WorkspaceTileColorPicker of
// settings-workspace-tile-color-picker.tsx in packages/frontend/src/components/features/settings.
// The workspace has no abbreviation of its own and the automatic tile color, so the Automatic
// swatch is selected.
import { Check, Copy, FolderOpen, Pipette } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import "./RepositoryConfiguration.css";

/** The words of the two cards, the fields, and the picker. */
export const IDENTITY_TEXT = {
  title: "Workspace",
  description: "The workspace ID stays the same. You can change its name and repository folder.",
  workspaceName: "Workspace name",
  workspaceId: "Workspace ID",
  workspaceIdHint: "Agents and MCP clients use this ID.",
  repositoryPath: "Repository path",
  changeFolder: "Change folder",
  repositoryPathHint: "Use a different Git repository folder if this workspace has moved on disk.",
  tileTitle: "Workspace tile",
  tileDescription:
    "The tile marks this workspace in the workspace rail, the sidebar, and session lists.",
  abbreviation: "Abbreviation",
  abbreviationHint:
    "Up to 3 characters. Leave it blank to use the initials of the name. The tile shows it only when the repository has no image.",
  color: "Color",
  colorHint: "Automatic keeps the tile neutral. Custom takes any hex color.",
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
  /** The initials that the tile, the Automatic swatch, and the abbreviation placeholder show. */
  initials: string;
  repositoryPath: string;
};

/** A field of the Workspace card: grid gap-2 with the label over the control, and a hint. */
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
      {hint && <p className="repo-cfg-hint">{hint}</p>}
    </div>
  );
}

/** A setting row of the tile card: the label and the hint on the left, the control on the right. */
function TileRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="repo-cfg-tile-row">
      <div className="repo-cfg-card-head">
        <b>{label}</b>
        <p>{hint}</p>
      </div>
      {children}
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
      <div className="repo-cfg-card">
        <div className="repo-cfg-card-head">
          <b>{IDENTITY_TEXT.title}</b>
          <p>{IDENTITY_TEXT.description}</p>
        </div>
        <div className="repo-cfg-pair">
          <Field label={IDENTITY_TEXT.workspaceName}>
            <Input placeholder="" value={workspaceName} />
          </Field>
          <Field label={IDENTITY_TEXT.workspaceId} hint={IDENTITY_TEXT.workspaceIdHint}>
            <span className="repo-cfg-row">
              <Input
                placeholder=""
                value={workspaceId}
                className="repo-cfg-read-only repo-cfg-grow repo-cfg-mono"
              />
              <Button variant="outline" size="icon" className="repo-cfg-copy">
                <Copy />
              </Button>
            </span>
          </Field>
        </div>
        <Field label={IDENTITY_TEXT.repositoryPath} hint={IDENTITY_TEXT.repositoryPathHint}>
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
        </Field>
      </div>

      <div className="repo-cfg-card">
        <div className="repo-cfg-tile-head">
          <span className="repo-cfg-tile">{initials}</span>
          <div className="repo-cfg-card-head">
            <b>{IDENTITY_TEXT.tileTitle}</b>
            <p>{IDENTITY_TEXT.tileDescription}</p>
          </div>
        </div>
        <TileRow label={IDENTITY_TEXT.abbreviation} hint={IDENTITY_TEXT.abbreviationHint}>
          <Input placeholder={initials} className="repo-cfg-abbreviation" />
        </TileRow>
        <TileRow label={IDENTITY_TEXT.color} hint={IDENTITY_TEXT.colorHint}>
          <span className="repo-cfg-swatches">
            <span className="repo-cfg-swatch" data-selected="">
              <span className="repo-cfg-face repo-cfg-neutral">{initials.charAt(0)}</span>
              <span className="repo-cfg-mark">
                <Check />
              </span>
            </span>
            {TILE_PALETTE.map((hex) => (
              <span className="repo-cfg-swatch" key={hex}>
                <span className="repo-cfg-face" style={{ backgroundColor: hex }} />
              </span>
            ))}
            <span className="repo-cfg-swatch">
              <span className="repo-cfg-face repo-cfg-neutral repo-cfg-custom">
                <Pipette />
              </span>
            </span>
          </span>
        </TileRow>
      </div>
    </div>
  );
}
