import { WORKSPACE_ABBREVIATION_MAX_LENGTH, type SettingsRepoConfig } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deriveWorkspaceInitials } from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { WorkspaceTileColorPicker } from "./settings-workspace-tile-color-picker";

/** The label sits above its control in a narrow window and beside it in a wide one. */
const ROW_CLASS_NAME = "grid gap-2 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center sm:gap-4";

type WorkspaceTileFieldsProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The repository image. The tile shows it in place of the letters. */
  hasImage: boolean;
  /** The saved tile color, which Custom keeps after the user picks a palette color. */
  savedTileColor: string | null;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

/**
 * The letters and the color of the workspace tile. The parent mounts the fields again for each
 * workspace, so the custom color of one workspace never shows on another.
 */
export function WorkspaceTileFields({
  selectedRepoConfig,
  hasImage,
  savedTileColor,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: WorkspaceTileFieldsProps): ReactElement {
  return (
    <div className="grid gap-3">
      <div className={ROW_CLASS_NAME}>
        <Label htmlFor="repo-tile-letters">Tile letters</Label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Input
            id="repo-tile-letters"
            className="w-16 text-center"
            value={selectedRepoConfig.abbreviation ?? ""}
            placeholder={deriveWorkspaceInitials(selectedRepoConfig.workspaceName)}
            maxLength={WORKSPACE_ABBREVIATION_MAX_LENGTH}
            disabled={isDisabled}
            aria-describedby="repo-tile-letters-hint"
            onChange={(event) => {
              const abbreviation = event.currentTarget.value;
              onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, abbreviation }));
            }}
          />
          <p id="repo-tile-letters-hint" className="text-xs text-muted-foreground">
            {hasImage
              ? "The repository image shows in place of the letters."
              : `Up to ${WORKSPACE_ABBREVIATION_MAX_LENGTH}. Leave it blank to use the initials.`}
          </p>
        </div>
      </div>

      <div className={ROW_CLASS_NAME}>
        <Label id="repo-tile-color-label">Tile color</Label>
        <WorkspaceTileColorPicker
          pickedColor={selectedRepoConfig.tileColor ?? null}
          savedColor={savedTileColor}
          isDisabled={isDisabled}
          aria-labelledby="repo-tile-color-label"
          onChangeTileColor={(tileColor) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              tileColor: tileColor ?? undefined,
            }));
          }}
        />
      </div>
    </div>
  );
}
