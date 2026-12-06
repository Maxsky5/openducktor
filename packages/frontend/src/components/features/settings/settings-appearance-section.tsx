import {
  type AppearanceSettings,
  HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES,
  type HorizontalScrollbarVisibility,
  type SystemSettings,
} from "@openducktor/contracts";
import type { ReactElement } from "react";
import { ThemePicker } from "@/components/layout/theme-picker";
import { useTheme } from "@/components/layout/theme-provider";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { SettingsOpenInTool } from "./settings-open-in-tool";

type SettingsAppearanceSectionProps = {
  appearance: AppearanceSettings;
  system: SystemSettings;
  onUpdateSystem: (updater: (current: SystemSettings) => SystemSettings) => void;
  disabled: boolean;
  onUpdateAppearance: (updater: (current: AppearanceSettings) => AppearanceSettings) => void;
};

const horizontalScrollbarVisibilityLabels = {
  system: "System default",
  show: "Show",
  hide: "Hide",
} satisfies Record<HorizontalScrollbarVisibility, string>;

const horizontalScrollbarVisibilityOptions: {
  value: HorizontalScrollbarVisibility;
  label: string;
}[] = HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES.map((value) => ({
  value,
  label: horizontalScrollbarVisibilityLabels[value],
}));

const isHorizontalScrollbarVisibility = (value: string): value is HorizontalScrollbarVisibility =>
  HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES.some((candidate) => candidate === value);

export function SettingsAppearanceSection({
  appearance,
  system,
  onUpdateSystem,
  disabled,
  onUpdateAppearance,
}: SettingsAppearanceSectionProps): ReactElement {
  const { themePreference, setThemePreference } = useTheme();
  const themeLabelId = "appearance-theme-label";
  const themeDescriptionId = "appearance-theme-description";
  const labelId = "appearance-horizontal-scrollbars-label";
  const descriptionId = "appearance-horizontal-scrollbars-description";
  const selectedVisibility = appearance.horizontalScrollbarVisibility;
  const handleHorizontalScrollbarVisibilityChange = (value: string): void => {
    const horizontalScrollbarVisibility = value;
    if (
      horizontalScrollbarVisibility === selectedVisibility ||
      !isHorizontalScrollbarVisibility(horizontalScrollbarVisibility)
    ) {
      return;
    }

    onUpdateAppearance((current) => ({
      ...current,
      horizontalScrollbarVisibility,
    }));
  };

  return (
    <div className="grid gap-4 p-4">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-foreground">Appearance</h3>
        <p className="text-xs text-muted-foreground">
          Choose how OpenDucktor looks and which apps it uses.
        </p>
      </div>

      <div className="grid gap-3 rounded-md border border-border bg-card p-4 md:grid-cols-[minmax(0,1fr)_16rem] md:items-start">
        <div className="grid gap-2">
          <Label id={themeLabelId}>Theme</Label>
          <p id={themeDescriptionId} className="text-xs text-muted-foreground">
            System default follows the current operating system appearance. Light, Dark, and
            Midnight keep the chosen appearance on every system.
          </p>
        </div>

        <div>
          <ThemePicker
            value={themePreference}
            onValueChange={setThemePreference}
            disabled={disabled}
            triggerAriaLabelledBy={themeLabelId}
            triggerAriaDescribedBy={themeDescriptionId}
            triggerClassName="bg-card"
          />
        </div>
      </div>

      <SettingsOpenInTool system={system} disabled={disabled} onUpdateSystem={onUpdateSystem} />
      <div className="grid gap-3 rounded-md border border-border bg-card p-4 md:grid-cols-[minmax(0,1fr)_16rem] md:items-start">
        <div className="grid gap-2">
          <Label id="appearance-sidebar-sessions-label">Sidebar sessions</Label>
          <p id="appearance-sidebar-sessions-description" className="text-xs text-muted-foreground">
            Show one current session per task, plus every session that needs input. Ungrouped shows
            each session separately.
          </p>
        </div>
        <ToggleTabs
          aria-labelledby="appearance-sidebar-sessions-label"
          aria-describedby="appearance-sidebar-sessions-description"
          className="w-full"
          value={appearance.sidebarSessionGrouping}
          disabled={disabled}
          onValueChange={(sidebarSessionGrouping) =>
            onUpdateAppearance((current) => ({ ...current, sidebarSessionGrouping }))
          }
        >
          <ToggleTabsItem value="task" className="flex-1">
            By task
          </ToggleTabsItem>
          <ToggleTabsItem value="none" className="flex-1">
            Ungrouped
          </ToggleTabsItem>
        </ToggleTabs>
      </div>
      <div className="grid gap-3 rounded-md border border-border bg-card p-4 md:grid-cols-[minmax(0,1fr)_16rem] md:items-start">
        <div className="grid gap-2">
          <Label id={labelId}>Horizontal scrollbars</Label>
          <p id={descriptionId} className="text-xs text-muted-foreground">
            System default shows horizontal scrollbars on Windows and Linux, and hides them on
            macOS. Choose Show or Hide to override it on every platform.
          </p>
        </div>

        <div>
          <Combobox
            value={selectedVisibility}
            options={horizontalScrollbarVisibilityOptions}
            disabled={disabled}
            placeholder="Select visibility"
            searchPlaceholder="Search visibility options…"
            emptyText="No visibility option found."
            triggerAriaLabelledBy={labelId}
            triggerAriaDescribedBy={descriptionId}
            triggerClassName="bg-card"
            onValueChange={handleHorizontalScrollbarVisibilityChange}
          />
        </div>
      </div>
    </div>
  );
}
