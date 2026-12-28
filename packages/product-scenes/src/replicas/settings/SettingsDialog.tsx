// The Settings dialog of settings-dialog.tsx over a window: the header, the section menu of
// SettingsSidebar in settings-modal-sidebars.tsx, the panes of the sections that a scene shows, and
// the footer of settings-modal-footer.tsx. The window is at least md wide, so the menu is a column
// of buttons. The static frame shows the pane of `section`, and settings-dialog.ts shows one pane
// at a time.
import { LoaderCircle, Save, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { SETTINGS_SECTIONS } from "./settings-sections";
import "./SettingsDialog.css";

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["label"];

/** The words of the dialog: settings-dialog.tsx and settings-modal-footer.tsx. */
export const SETTINGS_TEXT = {
  title: "Settings",
  description: "Manage your agents, workspaces and app preferences.",
  cancel: "Cancel",
  save: "Save settings",
  saving: "Saving…",
} as const;

type SettingsDialogProps = {
  /** The section that the menu selects and whose pane shows in the static frame. */
  section: SettingsSection;
  /** The pane of each section that the scene shows. */
  panes: Partial<Record<SettingsSection, ReactNode>>;
};

export function SettingsHeader({ children }: { children?: ReactNode }): ReactElement {
  return (
    <div className="set-dialog-head" aria-description={SETTINGS_TEXT.description}>
      <b>{SETTINGS_TEXT.title}</b>
      {children}
      <span className="set-close">
        <X className="i16" />
      </span>
    </div>
  );
}

export function SettingsMenu({ section }: { section: SettingsSection }): ReactElement {
  return (
    <div className="set-menu">
      {SETTINGS_SECTIONS.map(({ label, Icon }) => (
        <Button
          variant={label === section ? "accent" : "ghost"}
          className="set-menu-item"
          data-settings-menu={label}
          key={label}
        >
          <span className="set-menu-label">
            <Icon />
            <span>{label}</span>
          </span>
        </Button>
      ))}
    </div>
  );
}

/** The footer of settings-modal-footer.tsx: Cancel at the start, and Save settings at the end. */
export function SettingsFooter(): ReactElement {
  return (
    <div className="set-dialog-foot">
      <Button variant="outline" data-settings-cancel="">
        {SETTINGS_TEXT.cancel}
      </Button>
      <Button className="set-save" data-settings-save="">
        <Save className="ui-idle-icon" />
        <LoaderCircle className="ui-busy-icon spin" />
        <span className="set-save-label">{SETTINGS_TEXT.save}</span>
        <span className="set-saving-label">{SETTINGS_TEXT.saving}</span>
      </Button>
    </div>
  );
}

export function SettingsDialog({ section, panes }: SettingsDialogProps): ReactElement {
  return (
    <div className="set-dialog" data-settings-dialog="">
      <SettingsHeader />
      <div className="set-dialog-body">
        <SettingsMenu section={section} />
        <div className="set-dialog-pane">
          {Object.entries(panes).map(([label, pane]) => (
            <div
              className="set-section"
              hidden={label !== section}
              data-settings-section={label}
              key={label}
            >
              {pane}
            </div>
          ))}
        </div>
      </div>
      <SettingsFooter />
    </div>
  );
}
