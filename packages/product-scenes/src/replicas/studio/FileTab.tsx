// The tab of a file in a session panel, from session-panel.tsx and session-panel-tab-icon.tsx: the
// icon of the type of the file and its name. A file that a click opens shows in the preview tab,
// whose label is italic, and the next opened file replaces it. The first edit keeps the tab, and a
// dot marks the unsaved changes. The tab has the parts of PanelTab.tsx.
import { X } from "lucide-react";
import type { ReactElement } from "react";
import { flag } from "../flag";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import "./PanelTab.css";
import "./FileTab.css";

type FileTabProps = {
  /** The scene hook of the tab. */
  id: string;
  path: string;
  active?: boolean;
};

export function FileTab({ id, path, active = false }: FileTabProps): ReactElement {
  return (
    <span className="ptab file-tab" data-active={flag(active)} data-ptab={id}>
      <span className="ptab-icon">
        <FileTypeIcon path={path} />
      </span>
      <span className="ptab-label">{path.slice(path.lastIndexOf("/") + 1)}</span>
      <i className="file-tab-unsaved" hidden data-unsaved="" />
      <span className="ptab-close">
        <X />
      </span>
    </span>
  );
}
