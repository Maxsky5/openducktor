import {
  type BrowserBox,
  type BrowserViewport,
  browserPageSize,
  sameBrowserPageSize,
  visibleBrowserPageSize,
} from "@openducktor/contracts";
import {
  DEFAULT_VIEW_BOX,
  type ElectronViewBox,
  type ElectronViewPoint,
  type ElectronViewSize,
} from "./electron-browser-geometry";
import type { ElectronPageLayout } from "./electron-browser-view-port";

/** Keeps the pan inside the page, so the area never shows space past an edge of the page. */
const clampPan = (
  pan: ElectronViewPoint,
  page: ElectronViewSize,
  area: ElectronViewSize,
): ElectronViewPoint => ({
  x: Math.min(Math.max(0, pan.x), Math.max(0, page.width - area.width)),
  y: Math.min(Math.max(0, pan.y), Math.max(0, page.height - area.height)),
});

/** The pan on one axis that shows `start` to `end` with the least move, or the start first. */
const revealAxis = (pan: number, start: number, end: number, visible: number): number => {
  if (start < pan) return start;
  if (end > pan + visible) return Math.min(start, end - visible);
  return pan;
};

/** The pan that shows the box in the area with the least move. A box that shows keeps the pan. */
const revealedPan = (
  pan: ElectronViewPoint,
  page: ElectronViewSize,
  area: ElectronViewSize,
  box: BrowserBox,
): ElectronViewPoint => {
  const visible = visibleBrowserPageSize(page, area);
  return {
    x: revealAxis(pan.x, box.x, box.x + box.width, visible.width),
    y: revealAxis(pan.y, box.y, box.y + box.height, visible.height),
  };
};

/**
 * Where the page of a panel tab shows: the window that shows it, its page area and its cover, its
 * page size, and its pan, in DIP. The pan is the page point at the top-left corner of the page area,
 * and it always stays inside the page. A reveal that comes while no window shows the page waits
 * for the next show, and then pans in the area of that show.
 */
export type PagePlacement = {
  readonly viewport: BrowserViewport | null;
  /** The viewport, with the last page area for what the viewport leaves out. */
  pageSize(): ElectronViewSize;
  /**
   * A window shows the page in `area`. A covered page keeps drawing but shows no pixel. A waiting
   * reveal pans now.
   */
  show(windowId: number, area: ElectronViewBox, covered: boolean): void;
  /** No window shows the page. It keeps its last area, so it keeps its size. */
  hide(): void;
  /** Where the shown page goes, or null while no window shows it. */
  layout(): { readonly windowId: number; readonly layout: ElectronPageLayout } | null;
  /** Sets the page size. Returns true when the page size changed. */
  setViewport(viewport: BrowserViewport | null): boolean;
  /** Pans toward `next`, inside the page. Returns true when the pan changed. */
  panTo(next: ElectronViewPoint): boolean;
  /** Pans across by `deltaX`, inside the page. Returns true when the pan changed. */
  panBy(deltaX: number): boolean;
  /**
   * Pans so the box shows, with the least move. While no window shows the page, the box waits for
   * the next show. Returns true when the pan changed.
   */
  reveal(box: ElectronViewBox): boolean;
  /**
   * The pan of the shown page that its window did not get yet, or null. A window gets each pan
   * once, and again after each new show.
   */
  takePanChange(): { readonly windowId: number; readonly pan: ElectronViewPoint } | null;
};

/**
 * The placement of a new panel page. Before its first show, the page has the size of
 * `DEFAULT_VIEW_BOX`.
 */
export const createPagePlacement = (initialViewport: BrowserViewport | null): PagePlacement => {
  let viewport = initialViewport;
  let lastArea: ElectronViewBox | null = null;
  let shown: { readonly windowId: number; readonly covered: boolean } | null = null;
  let pan: ElectronViewPoint = { x: 0, y: 0 };
  let sentPan: { readonly windowId: number; readonly pan: ElectronViewPoint } | null = null;
  let revealOnShow: ElectronViewBox | null = null;

  const area = (): ElectronViewBox => lastArea ?? DEFAULT_VIEW_BOX;
  const pageSize = (): ElectronViewSize => browserPageSize(viewport, area());
  const panTo = (next: ElectronViewPoint): boolean => {
    const clamped = clampPan(next, pageSize(), area());
    if (clamped.x === pan.x && clamped.y === pan.y) return false;
    pan = clamped;
    return true;
  };

  return {
    get viewport() {
      return viewport;
    },
    pageSize,
    show: (windowId, next, covered) => {
      if (shown?.windowId !== windowId) sentPan = null;
      shown = { windowId, covered };
      lastArea = next;
      const box = revealOnShow;
      revealOnShow = null;
      panTo(box === null ? pan : revealedPan(pan, pageSize(), next, box));
    },
    hide: () => {
      shown = null;
      sentPan = null;
    },
    layout: () =>
      shown === null
        ? null
        : {
            windowId: shown.windowId,
            layout: { area: area(), page: pageSize(), pan, covered: shown.covered },
          },
    setViewport: (next) => {
      const before = pageSize();
      viewport = next;
      panTo(pan);
      return !sameBrowserPageSize(before, pageSize());
    },
    panTo,
    panBy: (deltaX) => panTo({ x: pan.x + deltaX, y: pan.y }),
    reveal: (box) => {
      if (shown === null || lastArea === null) {
        revealOnShow = box;
        return false;
      }
      return panTo(revealedPan(pan, pageSize(), lastArea, box));
    },
    takePanChange: () => {
      if (shown === null) return null;
      const { windowId } = shown;
      if (sentPan?.windowId === windowId && sentPan.pan.x === pan.x && sentPan.pan.y === pan.y) {
        return null;
      }
      sentPan = { windowId, pan };
      return sentPan;
    },
  };
};
