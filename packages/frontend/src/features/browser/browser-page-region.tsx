import { type BrowserTabSummary, sameBrowserPageSize } from "@openducktor/contracts";
import { type ReactElement, type ReactNode, useLayoutEffect, useState } from "react";
import {
  BROWSER_PAGE_STRIP_SIZE,
  browserPageLayout,
  type WindowSize,
} from "./browser-page-geometry";
import { type BrowserPagePan, useBrowserPagePan } from "./browser-page-pans";
import type { ElectronBrowserRuntime } from "./browser-runtime";
import { BrowserPageStrip } from "./components/browser-page-strip";

/**
 * The page slot of an Electron tab and the scroll strips of a page that is larger than the slot.
 * The strips sit outside the slot, so the native page never covers them and the slot stays the
 * visible page area.
 */
export function BrowserPageRegion({
  tab,
  runtime,
  showsPage,
  slotId,
  children,
}: {
  tab: BrowserTabSummary;
  runtime: Pick<ElectronBrowserRuntime, "pans">;
  /** False while a view replaces the page, so no strip shows. */
  showsPage: boolean;
  /** The ID of the slot element, which the strips control. */
  slotId: string;
  /** The page slot. It fills the room that the strips leave. */
  children: ReactNode;
}): ReactElement {
  const [region, setRegion] = useState<HTMLElement | null>(null);
  const size = useElementSize(region);
  const { pans } = runtime;
  const zoomFactor = pans.zoomFactor();
  const pan = useBrowserPagePan(pans, tab.tabId);
  const { strips, area, page } = browserPageLayout(
    tab.fitSize ?? tab.viewport,
    zoomFactor,
    size,
    showsPage,
  );
  const panTo = (next: BrowserPagePan): void => pans.panTo(tab.tabId, next);

  return (
    <div ref={setRegion} className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        {children}
        {strips.vertical ? (
          <BrowserPageStrip
            orientation="vertical"
            controls={slotId}
            pageLength={page.height}
            trackLength={area.height}
            pan={pan.y}
            onPan={(y) => panTo({ x: pan.x, y })}
          />
        ) : null}
      </div>
      {strips.horizontal ? (
        <div className="flex shrink-0">
          <BrowserPageStrip
            orientation="horizontal"
            controls={slotId}
            pageLength={page.width}
            trackLength={area.width}
            pan={pan.x}
            onPan={(x) => panTo({ x, y: pan.y })}
          />
          {strips.vertical ? (
            <div
              aria-hidden="true"
              className="shrink-0"
              style={{ width: BROWSER_PAGE_STRIP_SIZE }}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The content box of an element, which follows each resize. Null until the first measure. */
const useElementSize = (element: HTMLElement | null): WindowSize | null => {
  const [size, setSize] = useState<WindowSize | null>(null);
  useLayoutEffect(() => {
    if (element === null) return;
    const update = (width: number, height: number): void => {
      const next = { width, height };
      setSize((current) =>
        current !== null && sameBrowserPageSize(current, next) ? current : next,
      );
    };
    // The first size comes before paint, so the strips and the slot show at once at their place.
    const box = element.getBoundingClientRect();
    update(box.width, box.height);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) update(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
};
