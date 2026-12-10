import { WORKSPACE_ABBREVIATION_MAX_LENGTH, type SettingsRepoConfig } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deriveWorkspaceInitials } from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { SettingsCard, SettingsCardRow } from "./settings-card-row";
import { WorkspaceTileColorPicker } from "./settings-workspace-tile-color-picker";

type WorkspaceTileCardProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The repository image. The tile shows it in place of the letters. */
  iconDataUrl: string | null;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

/** The look of the workspace tile: a live preview, its letters, and its color. */
export function WorkspaceTileCard({
  selectedRepoConfig,
  iconDataUrl,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: WorkspaceTileCardProps): ReactElement {
  const tileColor = selectedRepoConfig.tileColor ?? null;
  const workspace = {
    workspaceName: selectedRepoConfig.workspaceName,
    abbreviation: selectedRepoConfig.abbreviation ?? null,
    iconDataUrl,
  };

  return (
    <SettingsCard title="Workspace tile">
      <SettingsCardRow
        label={<p className="text-sm font-medium text-foreground">Preview</p>}
        description="The tile shows next to the workspace name in the app."
      >
        <div
          aria-hidden="true"
          className="flex min-w-0 items-center gap-2.5 rounded-md border border-border bg-well-30 px-2.5 py-2"
        >
          <WorkspaceTile size="sm" workspace={{ ...workspace, tileColor }} />
          <span className="truncate text-sm font-medium text-foreground">
            {selectedRepoConfig.workspaceName}
          </span>
        </div>
      </SettingsCardRow>

      <SettingsCardRow
        label={<Label htmlFor="repo-tile-letters">Letters</Label>}
        descriptionId="repo-tile-letters-description"
        description={
          iconDataUrl === null
            ? `Up to ${WORKSPACE_ABBREVIATION_MAX_LENGTH} characters. Leave it blank to use letters from the name.`
            : "The tile shows the repository image in place of the letters."
        }
      >
        <Input
          id="repo-tile-letters"
          value={selectedRepoConfig.abbreviation ?? ""}
          placeholder={deriveWorkspaceInitials(selectedRepoConfig.workspaceName)}
          maxLength={WORKSPACE_ABBREVIATION_MAX_LENGTH}
          disabled={isDisabled}
          aria-describedby="repo-tile-letters-description"
          onChange={(event) => {
            const abbreviation = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, abbreviation }));
          }}
        />
      </SettingsCardRow>

      <SettingsCardRow
        label={<Label id="repo-tile-color-label">Color</Label>}
        descriptionId="repo-tile-color-description"
        description="A color helps you find this workspace faster."
      >
        <WorkspaceTileColorPicker
          pickedColor={tileColor}
          workspace={workspace}
          isDisabled={isDisabled}
          aria-labelledby="repo-tile-color-label"
          aria-describedby="repo-tile-color-description"
          onChangeTileColor={(nextTileColor) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              tileColor: nextTileColor ?? undefined,
            }));
          }}
        />
      </SettingsCardRow>
    </SettingsCard>
  );
}
