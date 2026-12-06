import {
  type BrowserBox,
  type BrowserViewport,
  visibleBrowserPageSize,
} from "@openducktor/contracts";
import type { BrowserPagePan } from "./browser-page-pans";

/** A size in CSS px of this window. */
export type WindowSize = { readonly width: number; readonly height: number };

/** The scroll strips of a page region. */
type BrowserPageStrips = { readonly horizontal: boolean; readonly vertical: boolean };

/** A page region without scroll strips. */
const NO_STRIPS: BrowserPageStrips = { horizontal: false, vertical: false };

/** The text of a page size, such as `1280` or `390 × 844`. */
export const browserViewportLabel = (viewport: BrowserViewport): string =>
  viewport.height === null ? `${viewport.width}` : `${viewport.width} × ${viewport.height}`;

/** The thickness of a scroll strip, in CSS px. */
export const BROWSER_PAGE_STRIP_SIZE = 10;

/**
 * The page width in CSS px of this window. A viewport is in page CSS px, which are window DIP at
 * page zoom 100%, so it divides by the zoom of the window. Without a viewport, the page width is
 * the area width.
 */
export const windowPageWidth = (
  viewport: BrowserViewport | null,
  zoomFactor: number,
  areaWidth: number,
): number => (viewport === null ? areaWidth : viewport.width / zoomFactor);

/** The page size in CSS px of this window. What the viewport leaves out follows the page area. */
export const windowPageSize = (
  viewport: BrowserViewport | null,
  zoomFactor: number,
  area: WindowSize,
): WindowSize => ({
  width: windowPageWidth(viewport, zoomFactor, area.width),
  height:
    viewport === null || viewport.height === null ? area.height : viewport.height / zoomFactor,
});

/**
 * The scroll strips of a page region. A horizontal strip shows while the page is wider than its
 * area. A vertical strip shows only with a fixed height, while the page is taller. Each strip
 * takes its room from the area, so each one can make the other necessary.
 */
const pageStrips = (
  viewport: BrowserViewport | null,
  zoomFactor: number,
  region: WindowSize,
): BrowserPageStrips => {
  if (viewport === null) return NO_STRIPS;
  const page = windowPageSize(viewport, zoomFactor, region);
  const fixedHeight = viewport.height !== null;
  let horizontal = false;
  let vertical = false;
  // Two passes settle the case where one strip makes the other necessary.
  for (let pass = 0; pass < 2; pass += 1) {
    horizontal = page.width > region.width - (vertical ? BROWSER_PAGE_STRIP_SIZE : 0);
    vertical =
      fixedHeight && page.height > region.height - (horizontal ? BROWSER_PAGE_STRIP_SIZE : 0);
  }
  return { horizontal, vertical };
};

/** The layout of a page region: its scroll strips, the page area that they leave, and the page. */
export type BrowserPageLayout = {
  readonly strips: BrowserPageStrips;
  readonly area: WindowSize;
  readonly page: WindowSize;
};

/**
 * The layout of a page region of this size. A region that is not measured yet, or that shows no
 * page, shows no strip, so a first render never takes room from the page area.
 */
export const browserPageLayout = (
  viewport: BrowserViewport | null,
  zoomFactor: number,
  region: WindowSize | null,
  showsPage: boolean,
): BrowserPageLayout => {
  const size = region ?? { width: 0, height: 0 };
  const strips = showsPage && region !== null ? pageStrips(viewport, zoomFactor, size) : NO_STRIPS;
  const area = {
    width: size.width - (strips.vertical ? BROWSER_PAGE_STRIP_SIZE : 0),
    height: size.height - (strips.horizontal ? BROWSER_PAGE_STRIP_SIZE : 0),
  };
  return { strips, area, page: windowPageSize(viewport, zoomFactor, area) };
};

/** A box in viewport pixels of the window. */
type WindowBox = { readonly left: number; readonly top: number } & WindowSize;

/**
 * The part of a page area that the native page covers: from the corner of the area, at most the
 * page size. A host overlay replaces the page with its snapshot only when it overlaps this part.
 */
export const visiblePageBox = (
  area: WindowBox,
  viewport: BrowserViewport | null,
  zoomFactor: number,
): WindowBox => ({
  left: area.left,
  top: area.top,
  ...visibleBrowserPageSize(windowPageSize(viewport, zoomFactor, area), area),
});

/** A box from the top-left corner of the page, moved to the top-left corner of the page area. */
export const boxInArea = (box: BrowserBox, pan: BrowserPagePan): BrowserBox => ({
  ...box,
  x: box.x - pan.x,
  y: box.y - pan.y,
});
