import { visibleBrowserPageSize } from "@openducktor/contracts";
import electron from "electron";
import {
  DEFAULT_VIEW_BOX,
  type ElectronViewBox,
  type ElectronViewPoint,
  type ElectronViewSize,
  sameBox,
} from "./electron-browser-geometry";
import type { ElectronBrowserGuest } from "./electron-browser-guest";
import type { ElectronPageClipper } from "./electron-browser-page-clipper";
import { HARDENED_GUEST_PREFERENCES } from "./electron-browser-policy";

/** Where a shown page goes in its window. */
export type ElectronPageLayout = {
  /** The page area of the panel slot, in the content view of the window. */
  readonly area: ElectronViewBox;
  /** The page viewport. It can be larger or smaller than the area. */
  readonly page: ElectronViewSize;
  /** The page point at the top-left corner of the area. The engine keeps it inside the page. */
  readonly pan: ElectronViewPoint;
  /** A host overlay covers the page, so the page keeps drawing but shows no pixel. */
  readonly covered: boolean;
};

/** A window that holds page views. A `BrowserWindow` and the keeper window are owners. */
export type ElectronViewOwner = {
  readonly contentView: {
    addChildView(view: electron.View): void;
    removeChildView(view: electron.View): void;
  };
  /** The width and the height of the content view. */
  getContentSize(): number[];
  /** The `NSView*` of the content view on macOS. */
  getNativeWindowHandle(): Buffer;
  isDestroyed(): boolean;
};

/** One page of a browser tab. The engine reads its `webContents` and the port places it. */
export type ElectronBrowserView = {
  readonly webContents: ElectronBrowserGuest;
};

/**
 * Places the pages of panel tabs. Each page is a `WebContentsView`, not a `<webview>` guest, so a
 * CDP input command never moves the keyboard focus of the window that shows the page.
 *
 * A view draws only while it is attached to a shown window and visible. A detached view produces
 * no compositor frames, so a CDP screenshot waits for a frame that never comes. While an agent or
 * a capture needs a page that no panel shows, the port keeps it visible in the keeper window: one
 * pixel, no opacity, no focus, no pointer. An idle page that no panel shows stays detached, so it
 * costs no frames, like a background tab of a browser.
 *
 * Each page view sits in a container view, which clips it. The container covers the part of the
 * page area that the page fills, and the page sits at minus the pan inside it, so a page larger
 * than its area shows one part at 100%. A page that a host overlay covers keeps its window and its
 * size, while its container shrinks to the last pixel of the window, which the window corner hides.
 * The page stays visible to Chromium, so it keeps drawing and fires no visibility change, and it
 * shows again at once when the overlay closes.
 *
 * The page clipper of the platform makes each container clip its page view.
 */
export type ElectronBrowserViewPort = {
  /** Remembers the window of an OpenDucktor renderer, so the engine can place views in it. */
  registerWindow(windowId: number, window: ElectronViewOwner): void;
  unregisterWindow(windowId: number): void;
  create(partition: string): ElectronBrowserView;
  /**
   * Shows the view in the window at the layout, or returns false when the window is gone. A
   * covered view keeps its page size but shows no pixel the user can see.
   */
  showInWindow(view: ElectronBrowserView, windowId: number, layout: ElectronPageLayout): boolean;
  /** Keeps the view visible at the page size in the keeper window, which no user sees or reaches. */
  keepInKeeper(view: ElectronBrowserView, page: ElectronViewSize): void;
  /**
   * Removes the view from its window, so its page stops drawing until it shows again. The page
   * keeps the page size.
   */
  detach(view: ElectronBrowserView, page: ElectronViewSize): void;
  /** Removes the view from its window and ends its page. */
  close(view: ElectronBrowserView): void;
  /**
   * Closes the keeper window. The caller closes every page first, because a window that stays
   * open keeps the app from its `window-all-closed` quit.
   */
  closeKeeper(): void;
};

/** The keeper window is one pixel, so a user never sees it or reaches it with the pointer. */
const KEEPER_SIZE = 1;

/**
 * The options of the keeper window: no frame, no shadow, and never focusable. The keeper holds
 * pages that no panel shows, so it must never become the key window and take the keyboard focus
 * from the composer or the terminal. A non-focusable window still draws.
 */
export const keeperWindowOptions = (
  platform: NodeJS.Platform,
): electron.BaseWindowConstructorOptions => ({
  width: KEEPER_SIZE,
  height: KEEPER_SIZE,
  // Linux ignores window opacity, so keep its keeper outside every screen.
  x: platform === "linux" ? -KEEPER_SIZE : 0,
  y: platform === "linux" ? -KEEPER_SIZE : 0,
  show: false,
  frame: false,
  skipTaskbar: true,
  hasShadow: false,
  focusable: false,
});

/** A page view inside the container that clips it. */
type ElectronPageViews = {
  readonly native: ElectronBrowserView & Pick<electron.WebContentsView, "setBounds">;
  readonly container: electron.View;
};

type Frame = ElectronPageViews & {
  /** The page. Electron drops `native.webContents` before the page reports `destroyed`. */
  readonly guest: ElectronBrowserGuest;
  nativeBounds: ElectronViewBox;
  containerBounds: ElectronViewBox;
};

const setNativeBounds = (frame: Frame, bounds: ElectronViewBox): void => {
  if (sameBox(frame.nativeBounds, bounds)) return;
  frame.nativeBounds = bounds;
  frame.native.setBounds(bounds);
};

const setContainerBounds = (frame: Frame, bounds: ElectronViewBox): void => {
  if (sameBox(frame.containerBounds, bounds)) return;
  frame.containerBounds = bounds;
  frame.container.setBounds(bounds);
};

/** The page viewport, at minus the pan in its container. */
const pageBounds = (page: ElectronViewSize, pan: ElectronViewPoint): ElectronViewBox => ({
  x: -Math.round(pan.x),
  y: -Math.round(pan.y),
  width: page.width,
  height: page.height,
});

/** The part of the area that the page fills, from the top-left corner of the area. */
const filledArea = (area: ElectronViewBox, page: ElectronViewSize): ElectronViewBox => ({
  x: area.x,
  y: area.y,
  ...visibleBrowserPageSize(page, area),
});

/** The page viewport at the origin of its container. */
const unpannedBounds = (page: ElectronViewSize): ElectronViewBox => ({ x: 0, y: 0, ...page });

/** The last pixel of the window, which its rounded corner hides. */
const hiddenPixel = (owner: ElectronViewOwner): ElectronViewBox => {
  const [width = 1, height = 1] = owner.getContentSize();
  return { x: width - 1, y: height - 1, width: 1, height: 1 };
};

const createNativeViews = (partition: string): ElectronPageViews => {
  const native = new electron.WebContentsView({
    webPreferences: {
      ...HARDENED_GUEST_PREFERENCES,
      partition,
      // A navigation or a CDP input command must never move the focus of the host window.
      focusOnNavigation: false,
    },
  });
  native.setBackgroundColor("#ffffff");
  native.setBounds(DEFAULT_VIEW_BOX);
  const container = new electron.View();
  container.addChildView(native);
  return { native, container };
};

/**
 * The Electron view port. The keeper window is invisible, takes no focus, and ignores the
 * pointer. Chromium still counts it as visible, so the pages in it keep drawing at full speed.
 */
export const createElectronBrowserViewPort = (
  clipper: ElectronPageClipper<ElectronBrowserView>,
  createViews = createNativeViews,
): ElectronBrowserViewPort => {
  const windows = new Map<number, ElectronViewOwner>();
  /** The window that holds each placed page view. */
  const owners = new Map<ElectronBrowserView, ElectronViewOwner>();
  let keeper: electron.BaseWindow | null = null;

  const keeperWindow = (): electron.BaseWindow => {
    if (keeper !== null && !keeper.isDestroyed()) {
      return keeper;
    }
    const linux = process.platform === "linux";
    const window = new electron.BaseWindow(keeperWindowOptions(process.platform));
    if (process.platform === "darwin") {
      window.setHiddenInMissionControl(true);
    }
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    if (!linux) {
      window.setOpacity(0);
    }
    window.setAlwaysOnTop(true, "floating");
    keeper = window;
    return window;
  };

  const frames = new Map<ElectronBrowserView, Frame>();

  const frameOf = (view: ElectronBrowserView): Frame => {
    const frame = frames.get(view);
    if (frame === undefined) {
      throw new Error("The view port did not create this page view.");
    }
    return frame;
  };

  const unplace = (view: ElectronBrowserView): void => {
    const owner = owners.get(view);
    if (owner === undefined) {
      return;
    }
    // A closed window destroys its content view, but the page view outlives it.
    if (!owner.isDestroyed()) {
      owner.contentView.removeChildView(frameOf(view).container);
    }
    owners.delete(view);
    clipper.remove(owner, view);
  };

  const place = (view: ElectronBrowserView, owner: ElectronViewOwner): Frame => {
    const frame = frameOf(view);
    if (owners.get(view) !== owner) {
      unplace(view);
      owner.contentView.addChildView(frame.container);
      owners.set(view, owner);
    }
    return frame;
  };

  return {
    registerWindow(windowId, window) {
      windows.set(windowId, window);
    },
    unregisterWindow(windowId) {
      windows.delete(windowId);
    },
    create(partition) {
      const views = createViews(partition);
      const { native, container } = views;
      clipper.prepareContainer(container);
      container.setBounds(DEFAULT_VIEW_BOX);
      frames.set(native, {
        ...views,
        guest: native.webContents,
        nativeBounds: DEFAULT_VIEW_BOX,
        containerBounds: DEFAULT_VIEW_BOX,
      });
      return native;
    },
    showInWindow(view, windowId, { area, page, pan, covered }) {
      const window = windows.get(windowId);
      if (window === undefined || window.isDestroyed()) {
        return false;
      }
      const frame = place(view, window);
      const pageBox = pageBounds(page, pan);
      const visible = covered ? hiddenPixel(window) : filledArea(area, page);
      setNativeBounds(frame, pageBox);
      setContainerBounds(frame, visible);
      clipper.place(window, view, visible, pageBox);
      return true;
    },
    keepInKeeper(view, page) {
      const frame = place(view, keeperWindow());
      const bounds = unpannedBounds(page);
      setNativeBounds(frame, bounds);
      setContainerBounds(frame, bounds);
    },
    detach(view, page) {
      unplace(view);
      setNativeBounds(frameOf(view), unpannedBounds(page));
    },
    close(view) {
      const { guest } = frameOf(view);
      unplace(view);
      frames.delete(view);
      // `close()` without `waitForBeforeUnload` ends the page without `beforeunload`.
      if (!guest.isDestroyed()) guest.close();
    },
    closeKeeper() {
      const current = keeper;
      keeper = null;
      if (current !== null && !current.isDestroyed()) current.close();
    },
  };
};
