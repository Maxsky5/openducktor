import { WORKSPACE_ABBREVIATION_MAX_LENGTH, type SettingsRepoConfig } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deriveWorkspaceInitials } from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { WorkspaceTileColorPicker } from "./settings-workspace-tile-color-picker";

type WorkspaceTileFieldsProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The repository has an image, which the tile shows in place of the letters. */
  hasImage: boolean;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

/** The letters and the color of the workspace tile, side by side. */
export function WorkspaceTileFields({
  selectedRepoConfig,
  hasImage,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: WorkspaceTileFieldsProps): ReactElement {
  const initials = deriveWorkspaceInitials(selectedRepoConfig.workspaceName);

  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="grid content-start gap-2">
        <Label htmlFor="repo-tile-letters">Tile letters</Label>
        <Input
          id="repo-tile-letters"
          value={selectedRepoConfig.abbreviation ?? ""}
          placeholder={initials}
          maxLength={WORKSPACE_ABBREVIATION_MAX_LENGTH}
          disabled={isDisabled}
          aria-describedby={hasImage ? "repo-tile-letters-hint" : undefined}
          onChange={(event) => {
            const abbreviation = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, abbreviation }));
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
          pickedColor={selectedRepoConfig.tileColor ?? null}
          workspace={{
            workspaceName: selectedRepoConfig.workspaceName,
            abbreviation: selectedRepoConfig.abbreviation ?? null,
            iconDataUrl: null,
          }}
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
