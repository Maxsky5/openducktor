import electron, { type BaseWindow } from "electron";
import { runEditHistoryCommand } from "./edit-history-command";
import { createApplicationMenuTemplate, type MainMenuInput } from "./main-menu-template";

const { BrowserWindow, Menu, webContents } = electron;

export const installApplicationMenu = (
  input: Omit<MainMenuInput, "onReloadWindow" | "onEditHistory">,
): void => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      createApplicationMenuTemplate({
        ...input,
        onReloadWindow: reloadWindow,
        onEditHistory: (window, command) => {
          const page = window instanceof BrowserWindow ? window.webContents : null;
          void runEditHistoryCommand(command, page, () => webContents.getFocusedWebContents());
        },
      }),
    ),
  );
};

const reloadWindow = (window: BaseWindow | undefined, ignoreCache: boolean): void => {
  if (!(window instanceof BrowserWindow)) return;
  if (ignoreCache) window.webContents.reloadIgnoringCache();
  else window.webContents.reload();
};
