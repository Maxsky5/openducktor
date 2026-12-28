// The Settings dialog of settings-modal.tsx in a window under the md breakpoint: the select of the
// settings sections sits in the header, and the selects of the repository and of its section sit
// in one bar over the pane. settings-dialog.ts opens, saves, and closes it, as it does for the wide
// dialog of SettingsDialog.tsx.
import { X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Combobox } from "../ui/Combobox";
import type { RepositorySection } from "./RepositorySidebar";
import { SETTINGS_TEXT, SettingsFooter, type SettingsSection } from "./SettingsDialog";
import "./SettingsDialog.css";
import "./CompactSettings.css";

type CompactSettingsProps = {
  section: SettingsSection;
  /** The selected repository with the letters of its workspace tile. */
  repository: { name: string; tile: string };
  repositorySection: RepositorySection;
  /** The dialog is closed in the static frame. */
  hidden?: boolean;
  /** The pane of the repository section. */
  children: ReactNode;
};

export function CompactSettings({
  section,
  repository,
  repositorySection,
  hidden = false,
  children,
}: CompactSettingsProps): ReactElement {
  return (
    <div className="set-dialog" hidden={hidden} data-settings-dialog="">
      <div className="set-dialog-head cset-head">
        <b>{SETTINGS_TEXT.title}</b>
        <Combobox className="cset-section">
          <span>{section}</span>
        </Combobox>
        <span className="set-close">
          <X className="i16" />
        </span>
      </div>
      <div className="cset-bar">
        <Combobox>
          <span className="cset-tile">{repository.tile}</span>
          <span>{repository.name}</span>
        </Combobox>
        <Combobox>
          <span>{repositorySection}</span>
        </Combobox>
      </div>
      <div className="cset-pane">{children}</div>
      <SettingsFooter />
    </div>
  );
}
