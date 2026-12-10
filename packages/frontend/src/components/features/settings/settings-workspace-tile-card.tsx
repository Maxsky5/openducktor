import { WORKSPACE_ABBREVIATION_MAX_LENGTH, type SettingsRepoConfig } from "@openducktor/contracts";
import type { ReactElement, ReactNode } from "react";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deriveWorkspaceInitials,
  workspaceTileLabel,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { WorkspaceTileColorPicker } from "./settings-workspace-tile-color-picker";

type UpdateSelectedRepoConfig = (
  updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
) => void;

/** A setting row of the card: label and hint on the left, the control on the right when wide. */
function TileSettingRow({
  label,
  hint,
  children,
}: {
  label: ReactElement;
  hint: ReactElement;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="grid gap-3 border-t border-border pt-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-6">
      <div className="grid gap-1">
        {label}
        {hint}
      </div>
      {children}
    </div>
  );
}

type WorkspaceTileCardProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The repository image, which the tile shows in place of its label. */
  iconDataUrl: string | null;
  /** The saved tile color, which the Custom swatch keeps after the user picks a hue. */
  savedTileColor: string | null;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
};

/**
 * The look of the workspace tile: a live preview, the abbreviation, and the color. The parent
 * remounts the card for each workspace, so the custom color of one workspace never shows on
 * another.
 */
export function WorkspaceTileCard({
  selectedRepoConfig,
  iconDataUrl,
  savedTileColor,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: WorkspaceTileCardProps): ReactElement {
  const abbreviation = selectedRepoConfig.abbreviation ?? "";
  const initials = deriveWorkspaceInitials(selectedRepoConfig.workspaceName);
  const tileLabel = workspaceTileLabel(abbreviation, selectedRepoConfig.workspaceName);
  const tileColor = selectedRepoConfig.tileColor ?? null;

  return (
    <section
      aria-labelledby="repo-tile-title"
      className="grid gap-4 rounded-md border border-border bg-well-30 p-4"
    >
      <div className="flex items-center gap-3">
        <WorkspaceTile
          size="lg"
          workspace={{
            workspaceName: selectedRepoConfig.workspaceName,
            abbreviation,
            tileColor,
            iconDataUrl,
          }}
        />
        <div className="grid min-w-0 gap-1">
          <h3 id="repo-tile-title" className="text-sm font-medium text-foreground">
            Workspace tile
          </h3>
          <p className="text-xs text-muted-foreground">
            The tile marks this workspace in the workspace rail, the sidebar, and session lists.
          </p>
        </div>
      </div>

      <TileSettingRow
        label={<Label htmlFor="repo-tile-abbreviation">Abbreviation</Label>}
        hint={
          <p id="repo-tile-abbreviation-hint" className="text-xs text-muted-foreground">
            Up to {WORKSPACE_ABBREVIATION_MAX_LENGTH} characters. Leave it blank to use the initials
            of the name. The tile shows it only when the repository has no image.
          </p>
        }
      >
        <Input
          id="repo-tile-abbreviation"
          className="w-24"
          value={abbreviation}
          placeholder={initials}
          maxLength={WORKSPACE_ABBREVIATION_MAX_LENGTH}
          disabled={isDisabled}
          aria-describedby="repo-tile-abbreviation-hint"
          onChange={(event) => {
            const nextAbbreviation = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              abbreviation: nextAbbreviation,
            }));
          }}
        />
      </TileSettingRow>

      <TileSettingRow
        label={<Label id="repo-tile-color-label">Color</Label>}
        hint={
          <p id="repo-tile-color-hint" className="text-xs text-muted-foreground">
            Automatic keeps the tile neutral. Custom takes any hex color.
          </p>
        }
      >
        <WorkspaceTileColorPicker
          idPrefix="repo-tile"
          pickedColor={tileColor}
          savedColor={savedTileColor}
          tileLabel={tileLabel}
          isDisabled={isDisabled}
          aria-labelledby="repo-tile-color-label"
          aria-describedby="repo-tile-color-hint"
          onChangeTileColor={(nextTileColor) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              tileColor: nextTileColor ?? undefined,
            }));
          }}
        />
      </TileSettingRow>
    </section>
  );
}
