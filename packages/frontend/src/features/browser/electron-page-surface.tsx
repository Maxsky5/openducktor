import { type BrowserViewport, sameBrowserPageSize } from "@openducktor/contracts";
import { type ReactElement, useEffect, useState } from "react";
import type { ElectronPageViewBridge } from "@/lib/shell-bridge";
import type { BrowserFocusRegistry } from "./browser-focus-registry";
import type { BrowserPagePans } from "./browser-page-pans";
import { reportBrowserFailure } from "./report-browser-failure";
import type { WindowSize } from "./browser-page-geometry";
import { useCoveredPageSnapshot } from "./use-covered-page-snapshot";
import type { BrowserSurfacePlacement } from "./use-browser-surface-placement";
import { holdPageOccluders } from "./use-page-occluders";

type ElectronPageSurfaceProps = {
  bridge: ElectronPageViewBridge;
  focus: Pick<BrowserFocusRegistry, "registerPage" | "pagePlaced">;
  occluded: boolean;
  placement: BrowserSurfacePlacement;
  pans: BrowserPagePans;
  tabId: string;
  viewport: BrowserViewport | null;
};

/**
 * The native page view of one browser tab. The host draws the page, so the browser layer only
 * says where the page shows and when a host overlay covers it.
 *
 * A native page draws above every element of the window. While an overlay covers the page, the
 * surface shows a snapshot of the page in its place, and the host keeps the live page drawing
 * where the user cannot see it. The page is covered only after the snapshot painted, and the
 * snapshot leaves only after the live page is back, so the user never sees a gap. The snapshot
 * shows at the size and the pan of the live page, at 100%. Until the host applied the cover, the
 * overlays stay hidden, so an overlay never shows behind the live page.
 */
export function ElectronPageSurface({
  bridge,
  focus,
  occluded,
  placement,
  pans,
  tabId,
  viewport,
}: ElectronPageSurfaceProps): ReactElement | null {
  /** The last page area that the host applied, so each capture shows the size it draws. */
  const [placed, setPlaced] = useState<WindowSize | null>(null);
  /**
   * The host answered the last cover request: it hid the live page under its snapshot, or it
   * failed. A failed cover shows the overlays anyway, so they never stay hidden.
   */
  const [coverSettled, setCoverSettled] = useState(false);
  const covering = placement.visible && occluded;
  const snapshot = useCoveredPageSnapshot({ bridge, pans, tabId, covering, placed, viewport });
  const { clear: clearSnapshot, ready: snapshotReady } = snapshot;
  const coverPending = covering && !coverSettled;

  useEffect(() => (coverPending ? holdPageOccluders() : undefined), [coverPending]);

  useEffect(
    () =>
      focus.registerPage(tabId, () => {
        void bridge
          .focusPage(tabId)
          .catch(reportBrowserFailure("Could not focus the browser page"));
      }),
    [bridge, focus, tabId],
  );

  // A native page outlives its React component, so an unmounted surface gives up its place. A tab
  // that closes first has no place left, and a component that unmounts cannot show a failure.
  useEffect(
    () => () => {
      void bridge.setSurface({ tabId, visible: false }).catch(() => undefined);
    },
    [bridge, tabId],
  );

  useEffect(() => {
    if (!placement.visible) {
      clearSnapshot();
      setPlaced(null);
      setCoverSettled(false);
      void bridge
        .setSurface({ tabId, visible: false })
        .catch(reportBrowserFailure("Could not place the browser page"));
      return;
    }
    // The live page keeps showing until its first snapshot painted, so the overlay never shows a
    // gap. A newer snapshot keeps the page covered while it loads.
    const cover = covering && snapshotReady;
    // A page that comes back counts as shown at once, so a new overlay waits for a new cover.
    if (!cover) setCoverSettled(false);
    const size = { width: placement.width, height: placement.height };
    let cancelled = false;
    bridge
      .setSurface({
        tabId,
        visible: true,
        covered: cover,
        bounds: { x: placement.left, y: placement.top, ...size },
      })
      .then(
        () => {
          if (cancelled) return;
          if (cover) setCoverSettled(true);
          setPlaced((current) =>
            current !== null && sameBrowserPageSize(current, size) ? current : size,
          );
          // The live page shows over the snapshot when the host places it, so the snapshot can go.
          if (!covering) clearSnapshot();
          focus.pagePlaced(tabId);
        },
        (cause: unknown) => {
          if (!cancelled && cover) setCoverSettled(true);
          reportBrowserFailure("Could not place the browser page")(cause);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [
    bridge,
    clearSnapshot,
    covering,
    focus,
    placement.height,
    placement.left,
    placement.top,
    placement.visible,
    placement.width,
    snapshotReady,
    tabId,
  ]);

  return snapshot.view;
}
