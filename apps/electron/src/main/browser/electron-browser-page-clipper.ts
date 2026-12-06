import type { NativePageHitClip } from "@openducktor/process-native";
import type electron from "electron";
import type { ElectronViewBox } from "./electron-browser-geometry";

/** A window that holds page views, as the clipper sees it. */
type ClipWindow = {
  isDestroyed(): boolean;
  /** The `NSView*` of the content view on macOS. */
  getNativeWindowHandle(): Buffer;
};

/** The container view of a page view, as the clipper sees it. */
type ClipContainer = Pick<electron.View, "setBackgroundBlur" | "setBorderRadius">;

/**
 * How the container of each page view clips its page. A page view can be larger than its container,
 * so a page larger than its area shows one part at 100%.
 */
export type ElectronPageClipper<View> = {
  /** Prepares a new container to clip its page view. */
  prepareContainer(container: ClipContainer): void;
  /**
   * The view shows in the window: the container shows the `visible` box of the window, and the page
   * sits at `page` in the container.
   */
  place(window: ClipWindow, view: View, visible: ElectronViewBox, page: ElectronViewBox): void;
  /** The view left the window. */
  remove(window: ClipWindow, view: View): void;
};

/** Chromium clips a page view to its container on Windows and Linux, so nothing remains to do. */
export const CHROMIUM_PAGE_CLIPPER: ElectronPageClipper<unknown> = {
  prepareContainer: () => undefined,
  place: () => undefined,
  remove: () => undefined,
};

/**
 * The corner radius of the macOS layer mask of a container. A layer mask needs a rounded corner, so
 * the radius is the smallest one, 1 device-independent pixel. A radius of 0 removes the clip path,
 * and then the mask hides the whole page.
 */
const MAC_MASK_RADIUS = 1;

/** The page hit clip of a page box in a container that shows the visible box of the window. */
const pageHitClip = (visible: ElectronViewBox, page: ElectronViewBox): NativePageHitClip => ({
  page: { ...page, x: visible.x + page.x, y: visible.y + page.y },
  visible,
});

const sameBox = (a: ElectronViewBox, b: ElectronViewBox): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const sameHitClip = (a: NativePageHitClip, b: NativePageHitClip): boolean =>
  sameBox(a.page, b.page) && sameBox(a.visible, b.visible);

/**
 * The macOS clipper. Chromium does not clip a native view on macOS
 * (`NativeViewHostMac::InstallClip` is not implemented), so each container gets a layer mask, which
 * clips the drawing, and each window gets the hit clips of its pages, which send a pointer event at
 * a hidden part of a page to the views below it. A window keeps a clip only after it got it, so a
 * failed send gets a retry at the next placement.
 */
export const createMacPageClipper = <View>(
  setPageHitClips: (windowHandle: Buffer, clips: NativePageHitClip[]) => void,
): ElectronPageClipper<View> => {
  const sentClips = new Map<ClipWindow, Map<View, NativePageHitClip>>();

  const send = (window: ClipWindow, next: Map<View, NativePageHitClip>): void => {
    // A closed window has no content view left to clip.
    if (!window.isDestroyed()) setPageHitClips(window.getNativeWindowHandle(), [...next.values()]);
    if (next.size === 0) sentClips.delete(window);
    else sentClips.set(window, next);
  };

  return {
    prepareContainer(container) {
      // A blur of 0 gives the container a layer, which the corner radius masks.
      container.setBackgroundBlur(0);
      container.setBorderRadius(MAC_MASK_RADIUS);
    },
    place(window, view, visible, page) {
      const clip = pageHitClip(visible, page);
      const current = sentClips.get(window);
      const sent = current?.get(view);
      if (sent !== undefined && sameHitClip(sent, clip)) return;
      send(window, new Map(current).set(view, clip));
    },
    remove(window, view) {
      const current = sentClips.get(window);
      if (current?.has(view) !== true) return;
      const next = new Map(current);
      next.delete(view);
      send(window, next);
    },
  };
};
