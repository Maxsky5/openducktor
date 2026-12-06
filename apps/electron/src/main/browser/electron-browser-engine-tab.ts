import type { BrowserGuestBinding, ElectronPopupWindow } from "./electron-browser-guest";
import type { PagePlacement } from "./electron-browser-page-placement";
import type { ElectronBrowserView } from "./electron-browser-view-port";

/** A permission request that waits for the host. It ends with the document that asked. */
export type PendingPermissionRequest = { readonly isMainFrame: boolean; end(): void };

type EngineTabBase = {
  readonly tabId: string;
  readonly workspaceId: string;
  /** The page URL. A renderer reload loads the tab again at this URL. */
  url: string;
  binding: BrowserGuestBinding | null;
  wakeHolds: number;
  allowUnloadOnce: boolean;
  readonly permissionRequests: Set<PendingPermissionRequest>;
};

/** A tab that the panels of an OpenDucktor window show. */
export type PanelEngineTab = EngineTabBase & {
  readonly surface: "panel";
  /** The page view, or null until the engine created it. */
  view: ElectronBrowserView | null;
  readonly placement: PagePlacement;
  /** A user focus request that waits for the page to show again. */
  focusOnShow: boolean;
};

/** A popup that keeps its own window, so it follows that window and no panel shows it. */
export type PopupWindowEngineTab = EngineTabBase & {
  readonly surface: "popup_window";
  readonly popupWindow: ElectronPopupWindow;
};

/** The engine state of one browser tab. */
export type EngineTab = PanelEngineTab | PopupWindowEngineTab;
