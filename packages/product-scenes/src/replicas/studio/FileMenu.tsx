// The menu of a file, from file-menu-items.tsx: Open in, Open with, and the default app, then
// Reveal, Download, and the copy actions. FloatingFileMenu of floating-file-menu.tsx opens it at the
// pointer for a link in a reply. The first item shows the icon of its app. The product takes the
// icon of an installed app, and the replica shows the icon that the product uses without one.
import {
  AppWindow,
  AppWindowMac,
  ChevronRight,
  Copy,
  Download,
  FolderSearch,
  type LucideIcon,
  SquareArrowOutUpRight,
} from "lucide-react";
import { Fragment, type ReactElement } from "react";
import { flag } from "../flag";
import { type KeyLabels, keyPlatform, type KeyPlatform } from "../keys";
import "../ui/Menu.css";
import "./FileMenu.css";

/** The file manager of each platform: FILE_MANAGER_TOOLS of use-file-menu.ts, with its label. */
export const FILE_MANAGERS = {
  mac: "Finder",
  pc: "File Explorer",
} as const satisfies Record<KeyPlatform, string>;

/** The items of the menu, by the scene hook of each item. */
type FileMenuItem = { id: string; label: string; Icon: LucideIcon; submenu?: true };

/** The groups of the menu for the editor `editor`, with a separator between two groups. */
export function fileMenuGroups(
  editor: string,
  platform: KeyPlatform,
): readonly (readonly FileMenuItem[])[] {
  return [
    [
      { id: "open", label: `Open in ${editor}`, Icon: AppWindowMac },
      { id: "open-with", label: "Open with", Icon: AppWindow, submenu: true },
      { id: "default-app", label: "Open with default app", Icon: SquareArrowOutUpRight },
    ],
    [{ id: "reveal", label: `Reveal in ${FILE_MANAGERS[platform]}`, Icon: FolderSearch }],
    [{ id: "download", label: "Download", Icon: Download }],
    [
      { id: "copy-name", label: "Copy file name", Icon: Copy },
      { id: "copy-relative", label: "Copy relative path", Icon: Copy },
      { id: "copy-full", label: "Copy full path", Icon: Copy },
    ],
  ];
}

type FileMenuProps = {
  editor: string;
  keys: KeyLabels;
  /** The item under the pointer in the static frame. */
  active: string;
};

export function FileMenu({ editor, keys, active }: FileMenuProps): ReactElement {
  return (
    <div className="ui-menu file-menu" data-file-menu="">
      {fileMenuGroups(editor, keyPlatform(keys)).map((group, index) => (
        <Fragment key={group[0]?.id}>
          {index > 0 && <i className="ui-menu-line" />}
          {group.map(({ id, label, Icon, submenu }) => (
            <span
              className="ui-menu-item"
              data-menu-item={id}
              data-hover={flag(id === active)}
              key={id}
            >
              <Icon />
              <span>{label}</span>
              {submenu && <ChevronRight className="file-menu-more" />}
            </span>
          ))}
        </Fragment>
      ))}
    </div>
  );
}
