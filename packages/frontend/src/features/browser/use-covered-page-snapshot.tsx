import type { BrowserViewport } from "@openducktor/contracts";
import { type ReactElement, useCallback, useEffect, useReducer } from "react";
import type { ElectronBrowserBridge } from "@/lib/shell-bridge";
import type { WindowSize } from "./browser-page-geometry";
import { type BrowserPagePans, useBrowserPagePan } from "./browser-page-pans";
import { reportBrowserFailure } from "./browser-page-replacement";

/** A snapshot image and the size in CSS px of this window of the page that it shows. */
type PageSnapshotImage = { url: string; width: number; height: number };

type SnapshotState = {
  /** The snapshot that shows in place of the covered page. */
  shown: PageSnapshotImage | null;
  /** A newer capture that loads hidden, so `shown` stays until it can replace it. */
  loading: string | null;
  /** The shown snapshot painted, so the live page can make way for it. */
  painted: boolean;
  /** The last capture failed. The live page then stays where it is. */
  failed: boolean;
};

type SnapshotEvent =
  | { type: "capture_started" }
  | { type: "captured"; url: string }
  | { type: "capture_failed" }
  | { type: "loaded"; image: PageSnapshotImage }
  | { type: "painted"; url: string }
  | { type: "cleared" };

const NO_SNAPSHOT: SnapshotState = { shown: null, loading: null, painted: false, failed: false };

const nextSnapshot = (state: SnapshotState, event: SnapshotEvent): SnapshotState => {
  switch (event.type) {
    case "capture_started":
      return state.failed ? { ...state, failed: false } : state;
    case "captured":
      return { ...state, loading: event.url };
    case "capture_failed":
      return { ...state, failed: true };
    case "loaded":
      // A loaded image replaces the shown one. The first image paints only in the next frame. A
      // newer image replaces a painted one at once, so the page stays covered.
      return event.image.url === state.loading
        ? { shown: event.image, loading: null, painted: state.painted, failed: false }
        : state;
    case "painted":
      return state.shown?.url === event.url ? { ...state, painted: true } : state;
    case "cleared":
      return NO_SNAPSHOT;
  }
};

/**
 * The snapshot that replaces a native page while a host overlay covers it. Each covering, each
 * page area that the host applied, and each viewport change take a new capture, so a capture
 * always shows the size that the page draws. A new image loads hidden and replaces the shown one
 * only when it loaded, and it shows at its own pixel size, so a snapshot never stretches. The
 * caller renders `view` in the page area: the shown snapshot at the pan of the live page, and the
 * newer capture that loads hidden.
 */
export const useCoveredPageSnapshot = ({
  bridge,
  pans,
  tabId,
  covering,
  placed,
  viewport,
}: {
  bridge: Pick<ElectronBrowserBridge, "capturePage">;
  pans: BrowserPagePans;
  tabId: string;
  covering: boolean;
  /** The last page area that the host applied. A capture waits for it. */
  placed: WindowSize | null;
  viewport: BrowserViewport | null;
}) => {
  const [state, dispatch] = useReducer(nextSnapshot, NO_SNAPSHOT);
  // The placement effect of the page depends on `clear`, so it keeps one identity.
  const clear = useCallback((): void => dispatch({ type: "cleared" }), []);

  useEffect(() => {
    if (!covering || placed === null) return;
    dispatch({ type: "capture_started" });
    let cancelled = false;
    bridge.capturePage(tabId).then(
      (url) => {
        if (!cancelled) dispatch({ type: "captured", url });
      },
      (cause: unknown) => {
        if (cancelled) return;
        dispatch({ type: "capture_failed" });
        reportBrowserFailure("Could not keep the page visible under the window")(cause);
      },
    );
    return () => {
      cancelled = true;
    };
    // The caller keeps the same `placed` object for the same size, so only a new size captures
    // again. A new viewport changes the page size without a new area.
  }, [bridge, covering, placed, tabId, viewport?.height, viewport?.width]);

  const onLoaded = (image: HTMLImageElement, url: string): void => {
    const ratio = window.devicePixelRatio;
    dispatch({
      type: "loaded",
      image: { url, width: image.naturalWidth / ratio, height: image.naturalHeight / ratio },
    });
    // The next frame shows the new image, and only then the live page can make way.
    requestAnimationFrame(() => dispatch({ type: "painted", url }));
  };
  const { shown, loading } = state;

  return {
    /** The live page can make way: the snapshot painted, or no snapshot can come. */
    ready: state.failed || (state.shown !== null && state.painted),
    view: (
      <>
        {shown === null ? null : <PageSnapshot image={shown} pans={pans} tabId={tabId} />}
        {loading === null ? null : (
          <img
            alt=""
            aria-hidden="true"
            className="pointer-events-none invisible absolute"
            data-testid="browser-page-snapshot-loading"
            draggable={false}
            src={loading}
            onLoad={(event) => onLoaded(event.currentTarget, loading)}
          />
        )}
      </>
    ),
    /** The live page is back, so no snapshot shows. */
    clear,
  };
};

/**
 * The snapshot of a covered page, at the pan of the live page. Only this component follows the
 * pan, so a pan does not render the whole surface again.
 */
function PageSnapshot({
  image,
  pans,
  tabId,
}: {
  image: PageSnapshotImage;
  pans: BrowserPagePans;
  tabId: string;
}): ReactElement {
  const pan = useBrowserPagePan(pans, tabId);
  return (
    <img
      alt=""
      aria-hidden="true"
      className="pointer-events-none absolute max-w-none"
      style={{ left: -pan.x, top: -pan.y, width: image.width, height: image.height }}
      data-testid="browser-page-snapshot"
      draggable={false}
      src={image.url}
    />
  );
}
