import type { BaseWindow, MenuItemConstructorOptions } from "electron";
import type { EditHistoryCommand } from "./edit-history-command";

export type MainMenuInput = {
  isDevelopment: boolean;
  appName: string;
  onCheckForUpdates: () => void;
  /** Reloads the page of the focused window itself. */
  onReloadWindow: (window: BaseWindow | undefined, ignoreCache: boolean) => void;
  onEditHistory: (window: BaseWindow | undefined, command: EditHistoryCommand) => void;
};

const checkForUpdatesMenuItem = (onCheckForUpdates: () => void): MenuItemConstructorOptions => ({
  label: "Check for Updates...",
  click: () => onCheckForUpdates(),
});

/**
 * The `reload` and `forceReload` roles reload the focused page, and Electron names a `<webview>`
 * as focused whenever its window has the focus. These items reload the window page instead.
 */
const reloadMenuItems = (
  onReloadWindow: MainMenuInput["onReloadWindow"],
): MenuItemConstructorOptions[] => [
  {
    label: "Reload",
    accelerator: "CmdOrCtrl+R",
    click: (_item, window) => onReloadWindow(window, false),
  },
  {
    label: "Force Reload",
    accelerator: "Shift+CmdOrCtrl+R",
    click: (_item, window) => onReloadWindow(window, true),
  },
];

const mainMenu = (
  appName: string,
  onCheckForUpdates: () => void,
  onReloadWindow: MainMenuInput["onReloadWindow"],
): MenuItemConstructorOptions => ({
  label: appName,
  submenu: [
    ...reloadMenuItems(onReloadWindow),
    { type: "separator" },
    ...(process.platform === "darwin"
      ? ([
          { role: "about" },
          checkForUpdatesMenuItem(onCheckForUpdates),
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
        ] as const)
      : []),
    { type: "separator" },
    { role: "quit" },
  ],
});

const createHelpMenu = (onCheckForUpdates: () => void): MenuItemConstructorOptions => ({
  role: "help",
  submenu: [checkForUpdatesMenuItem(onCheckForUpdates)],
});

/**
 * The `undo` and `redo` roles run the history of Chromium, which does not know the changes that an
 * editor with its own history made. These items ask the page first.
 */
const createEditMenu = (
  onEditHistory: MainMenuInput["onEditHistory"],
): MenuItemConstructorOptions => ({
  label: "Edit",
  submenu: [
    {
      label: "Undo",
      accelerator: "CmdOrCtrl+Z",
      click: (_item, window) => onEditHistory(window, "undo"),
    },
    {
      label: "Redo",
      accelerator: process.platform === "win32" ? "Control+Y" : "Shift+CmdOrCtrl+Z",
      click: (_item, window) => onEditHistory(window, "redo"),
    },
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { role: "selectAll" },
  ],
});

export const createViewMenu = (isDevelopment: boolean): MenuItemConstructorOptions => ({
  label: "View",
  submenu: [
    ...(isDevelopment ? ([{ role: "toggleDevTools" }, { type: "separator" }] as const) : []),
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" },
  ],
});

export const createApplicationMenuTemplate = ({
  isDevelopment,
  appName,
  onCheckForUpdates,
  onReloadWindow,
  onEditHistory,
}: MainMenuInput): MenuItemConstructorOptions[] => {
  return [
    mainMenu(appName, onCheckForUpdates, onReloadWindow),
    createEditMenu(onEditHistory),
    createViewMenu(isDevelopment),
    { role: "windowMenu" },
    ...(process.platform === "darwin" ? [] : [createHelpMenu(onCheckForUpdates)]),
  ];
};
