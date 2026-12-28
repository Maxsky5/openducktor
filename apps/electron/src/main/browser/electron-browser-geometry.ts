import { type BrowserBox, BROWSER_DEFAULT_PAGE_SIZE } from "@openducktor/contracts";

/** A box in device-independent pixels of a window content view. */
export type ElectronViewBox = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export const sameBox = (a: ElectronViewBox, b: ElectronViewBox): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** A size in device-independent pixels. */
export type ElectronViewSize = { readonly width: number; readonly height: number };

/** A point in device-independent pixels. */
export type ElectronViewPoint = { readonly x: number; readonly y: number };

/** The size of a page that no panel showed yet, so its viewport is usable. */
export const DEFAULT_VIEW_BOX: ElectronViewBox = { x: 0, y: 0, ...BROWSER_DEFAULT_PAGE_SIZE };

/**
 * A point in CSS px, in DIP at `zoom`: the page zoom for a page point, or the window zoom for a
 * renderer point.
 */
export const scalePoint = (point: ElectronViewPoint, zoom: number): ElectronViewPoint => ({
  x: point.x * zoom,
  y: point.y * zoom,
});

/** A box in CSS px, in DIP at `zoom`, as `scalePoint` gives a point. */
export const scaleBox = (box: BrowserBox, zoom: number): BrowserBox => ({
  ...scalePoint(box, zoom),
  width: box.width * zoom,
  height: box.height * zoom,
});
