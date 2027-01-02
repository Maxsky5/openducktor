import { WORKSPACE_ABBREVIATION_MAX_LENGTH, type SettingsRepoConfig } from "@openducktor/contracts";
import { memo, type ReactElement } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deriveWorkspaceInitials } from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { WorkspaceTileColorPicker } from "./settings-workspace-tile-color-picker";

type WorkspaceTileFieldsProps = {
  workspaceId: string;
  workspaceName: string;
  abbreviation: string | null;
  tileColor: string | null;
  /** The repository has an image, which the tile shows in place of the letters. */
  hasImage: boolean;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

/** The letters and the color of the workspace tile, side by side. */
export const WorkspaceTileFields = memo(function WorkspaceTileFields({
  workspaceId,
  workspaceName,
  abbreviation,
  tileColor,
  hasImage,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: WorkspaceTileFieldsProps): ReactElement {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="grid content-start gap-2">
        <Label htmlFor="repo-tile-letters">Tile letters</Label>
        <Input
          id="repo-tile-letters"
          value={abbreviation ?? ""}
          placeholder={deriveWorkspaceInitials(workspaceName)}
          maxLength={WORKSPACE_ABBREVIATION_MAX_LENGTH}
          disabled={isDisabled}
          aria-describedby={hasImage ? "repo-tile-letters-hint" : undefined}
          onChange={(event) => {
            const nextAbbreviation = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              abbreviation: nextAbbreviation,
            }));
          }}
        />
        {hasImage ? (
          <p id="repo-tile-letters-hint" className="text-xs text-muted-foreground">
            The repository image shows in place of the letters.
          </p>
        ) : null}
      </div>

      <div className="grid content-start gap-2">
        <Label id="repo-tile-color-label">Tile color</Label>
        <WorkspaceTileColorPicker
          pickedColor={tileColor}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          abbreviation={abbreviation}
          isDisabled={isDisabled}
          aria-labelledby="repo-tile-color-label"
          onChangeTileColor={(nextTileColor) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              tileColor: nextTileColor ?? undefined,
            }));
          }}
        />
      </div>
    </div>
  );
});
