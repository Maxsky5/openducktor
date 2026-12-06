import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { BrowserViewport } from "@openducktor/contracts";
import type { ElectronBrowserBridge, ElectronPagePan } from "@/lib/shell-bridge";
import { createBrowserFocusRegistry } from "./browser-focus-registry";
import { withMockedToast } from "@/test-utils/mock-toast";
import { createBrowserPagePans } from "./browser-page-pans";
import { ElectronPageSurface } from "./electron-page-surface";
import type { BrowserSurfacePlacement } from "./use-browser-surface-placement";

const TAB_ID = "00000000-0000-4000-8000-000000000001";
const SNAPSHOT = "data:image/png;base64,AAAA";
const BOX = { left: 12, top: 24, width: 640, height: 480 };

const createBridge = () => {
  const setSurface = mock<ElectronBrowserBridge["setSurface"]>(async () => {});
  const capturePage = mock(async () => "data:image/png;base64,AAAA");
  const focusPage = mock(async () => {});
  let panListener: (pan: ElectronPagePan) => void = () => {};
  return {
    setSurface,
    capturePage,
    focusPage,
    /** Sends a pan from the host, as the main process does. */
    pan: (pan: ElectronPagePan) => panListener(pan),
    bridge: {
      surface: "electron",
      connect: async () => ({ send: async () => {}, close: () => {} }),
      setSurface,
      setPan: async () => {},
      subscribePan: (listener) => {
        panListener = listener;
        return () => {};
      },
      zoomFactor: () => 1.25,
      capturePage,
      focusPage,
      pickFiles: async () => [],
    } satisfies ElectronBrowserBridge,
  };
};

/** The CSS px size of the page in each snapshot image, by its URL. */
const imageSizes = new Map<string, { width: number; height: number }>();
const naturalSizes = {
  naturalWidth: Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth"),
  naturalHeight: Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight"),
};

/** The test DOM loads no image data, so each image gets the pixel size of its page. */
beforeEach(() => {
  for (const [name, side] of [
    ["naturalWidth", "width"],
    ["naturalHeight", "height"],
  ] as const) {
    Object.defineProperty(HTMLImageElement.prototype, name, {
      configurable: true,
      get(this: HTMLImageElement) {
        return (
          (imageSizes.get(this.getAttribute("src") ?? "")?.[side] ?? 0) * window.devicePixelRatio
        );
      },
    });
  }
});

afterEach(() => {
  imageSizes.clear();
  for (const [name, descriptor] of Object.entries(naturalSizes)) {
    if (descriptor) Object.defineProperty(HTMLImageElement.prototype, name, descriptor);
  }
});

/** Waits until the snapshot with this URL shows and painted. */
const shownSnapshot = async (url: string) => {
  await waitFor(() =>
    expect(screen.getByTestId("browser-page-snapshot").getAttribute("src")).toBe(url),
  );
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  return screen.getByTestId("browser-page-snapshot");
};

const placement = (visible: boolean): BrowserSurfacePlacement => ({ visible, ...BOX });

const renderSurface = (
  bridge: ElectronBrowserBridge,
  current: BrowserSurfacePlacement,
  occluded: boolean,
  viewport: BrowserViewport | null = null,
) => {
  const focus = createBrowserFocusRegistry();
  const pans = createBrowserPagePans(bridge);
  pans.start();
  const result = render(
    <ElectronPageSurface
      bridge={bridge}
      focus={focus}
      occluded={occluded}
      placement={current}
      pans={pans}
      tabId={TAB_ID}
      viewport={viewport}
    />,
  );
  return {
    ...result,
    rerenderSurface: (
      next: BrowserSurfacePlacement,
      nextOccluded: boolean,
      nextViewport: BrowserViewport | null = viewport,
    ) =>
      result.rerender(
        <ElectronPageSurface
          bridge={bridge}
          focus={focus}
          occluded={nextOccluded}
          placement={next}
          pans={pans}
          tabId={TAB_ID}
          viewport={nextViewport}
        />,
      ),
  };
};

describe("ElectronPageSurface", () => {
  test("places a shown page in its window", async () => {
    const { bridge, setSurface, capturePage } = createBridge();
    renderSurface(bridge, placement(true), false);

    await waitFor(() =>
      expect(setSurface).toHaveBeenCalledWith({
        tabId: TAB_ID,
        visible: true,
        covered: false,
        bounds: { x: 12, y: 24, width: 640, height: 480 },
      }),
    );
    expect(capturePage).not.toHaveBeenCalled();
  });

  test("covers the page after its snapshot painted, and keeps the snapshot until the page is back", async () => {
    const { bridge, setSurface, capturePage } = createBridge();
    let placed = (): void => {};
    let covered = false;
    let snapshotShownWhenCovered = false;
    setSurface.mockImplementation(async (input) => {
      if (input.covered === true) {
        covered = true;
        snapshotShownWhenCovered =
          document.querySelector("[data-testid=browser-page-snapshot]") !== null;
      }
      // The live page that comes back after the overlay waits for the host.
      if (covered && input.visible && input.covered !== true) {
        await new Promise<void>((resolve) => {
          placed = resolve;
        });
      }
    });
    imageSizes.set(SNAPSHOT, { width: 640, height: 480 });
    const { queryByTestId, rerenderSurface } = renderSurface(bridge, placement(true), true);
    const bounds = { x: 12, y: 24, width: 640, height: 480 };

    await shownSnapshot(SNAPSHOT);
    await waitFor(() => expect(snapshotShownWhenCovered).toBe(true));
    expect(capturePage).toHaveBeenCalledTimes(1);
    // The page made way only after its snapshot showed in its place.
    expect(snapshotShownWhenCovered).toBe(true);
    expect(setSurface).toHaveBeenLastCalledWith({
      tabId: TAB_ID,
      visible: true,
      covered: true,
      bounds,
    });

    rerenderSurface(placement(true), false);
    expect(setSurface).toHaveBeenLastCalledWith({
      tabId: TAB_ID,
      visible: true,
      covered: false,
      bounds,
    });
    expect(queryByTestId("browser-page-snapshot")).not.toBeNull();

    await act(async () => placed());
    expect(queryByTestId("browser-page-snapshot")).toBeNull();
  });

  test("hides the overlays from the start of a cover until the host hid the live page", async () => {
    const { bridge, setSurface } = createBridge();
    let applyCover = (): void => {};
    setSurface.mockImplementation(async (input) => {
      if (input.covered !== true) return;
      await new Promise<void>((resolve) => {
        applyCover = resolve;
      });
    });
    imageSizes.set(SNAPSHOT, { width: 640, height: 480 });
    const root = document.documentElement;
    const { rerenderSurface, unmount } = renderSurface(bridge, placement(true), false);
    expect(root.hasAttribute("data-page-occluders-held")).toBe(false);

    rerenderSurface(placement(true), true);
    expect(root.hasAttribute("data-page-occluders-held")).toBe(true);
    await shownSnapshot(SNAPSHOT);
    await waitFor(() =>
      expect(setSurface).toHaveBeenLastCalledWith(expect.objectContaining({ covered: true })),
    );
    // The snapshot painted, but the live page still shows until the host applies the cover.
    expect(root.hasAttribute("data-page-occluders-held")).toBe(true);

    await act(async () => applyCover());
    expect(root.hasAttribute("data-page-occluders-held")).toBe(false);

    rerenderSurface(placement(true), false);
    rerenderSurface(placement(true), true);
    expect(root.hasAttribute("data-page-occluders-held")).toBe(true);
    unmount();
    expect(root.hasAttribute("data-page-occluders-held")).toBe(false);
  });

  test("shows the overlays again when the host cannot apply a cover", async () => {
    await withMockedToast(async ({ toastErrorMock }) => {
      const { bridge, setSurface } = createBridge();
      setSurface.mockImplementation(async (input) => {
        if (input.covered === true) throw new Error("The page window closed.");
      });
      imageSizes.set(SNAPSHOT, { width: 640, height: 480 });
      const root = document.documentElement;
      const { unmount } = renderSurface(bridge, placement(true), true);

      await shownSnapshot(SNAPSHOT);
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
      expect(root.hasAttribute("data-page-occluders-held")).toBe(false);
      unmount();
    });
  });

  test("shows the snapshot of a wide page at 100%, at the pan of the live page", async () => {
    const { bridge, pan } = createBridge();
    renderSurface(bridge, placement(true), true, { width: 1280, height: null });
    // The host sends DIP: 375 DIP at a window zoom of 125% are 300 CSS px.
    act(() => pan({ tabId: TAB_ID, x: 375, y: 0 }));

    // 1280 page px in a window zoomed to 125% are 1024 CSS px. The free height follows the slot.
    imageSizes.set(SNAPSHOT, { width: 1024, height: 480 });
    const { style } = await shownSnapshot(SNAPSHOT);
    expect([style.left, style.top, style.width, style.height]).toEqual([
      "-300px",
      "0px",
      "1024px",
      "480px",
    ]);
  });

  test("a page that changes its size under an overlay gets a new snapshot, and the old one keeps its size", async () => {
    const { bridge, capturePage } = createBridge();
    let finishSecond: (url: string) => void = () => {};
    imageSizes.set("data:image/png;base64,FIRST", { width: 1024, height: 480 });
    imageSizes.set("data:image/png;base64,SECOND", { width: 720, height: 480 });
    capturePage
      .mockImplementationOnce(async () => "data:image/png;base64,FIRST")
      .mockImplementationOnce(() => new Promise<string>((resolve) => (finishSecond = resolve)));
    const { rerenderSurface } = renderSurface(bridge, placement(true), true, {
      width: 1280,
      height: null,
    });
    await shownSnapshot("data:image/png;base64,FIRST");

    rerenderSurface(placement(true), true, { width: 900, height: null });
    await waitFor(() => expect(capturePage).toHaveBeenCalledTimes(2));
    // The first snapshot keeps its size while the second loads.
    expect(screen.getByTestId("browser-page-snapshot").style.width).toBe("1024px");

    await act(async () => finishSecond("data:image/png;base64,SECOND"));
    expect((await shownSnapshot("data:image/png;base64,SECOND")).style.width).toBe("720px");
  });

  test("a slot that resizes before the first snapshot gets its new size before the next capture", async () => {
    const { bridge, setSurface, capturePage } = createBridge();
    const steps: string[] = [];
    setSurface.mockImplementation(async (input) => {
      if (input.bounds) steps.push(`place ${input.bounds.width}`);
    });
    let finishFirst: (url: string) => void = () => {};
    imageSizes.set("data:image/png;base64,FIRST", { width: 640, height: 480 });
    imageSizes.set("data:image/png;base64,SECOND", { width: 500, height: 480 });
    capturePage
      .mockImplementationOnce(() => {
        steps.push("capture");
        return new Promise<string>((resolve) => (finishFirst = resolve));
      })
      .mockImplementationOnce(async () => {
        steps.push("capture");
        return "data:image/png;base64,SECOND";
      });
    const { rerenderSurface } = renderSurface(bridge, placement(true), true);
    await waitFor(() => expect(capturePage).toHaveBeenCalledTimes(1));

    rerenderSurface({ ...placement(true), width: 500 }, true);
    await waitFor(() => expect(capturePage).toHaveBeenCalledTimes(2));
    await act(async () => finishFirst("data:image/png;base64,FIRST"));

    expect(steps.slice(0, 4)).toEqual(["place 640", "capture", "place 500", "capture"]);
    // The first capture came before the new size, so only the second one shows.
    expect((await shownSnapshot("data:image/png;base64,SECOND")).style.width).toBe("500px");
  });

  test("a render with the same placement places the page only once", async () => {
    const { bridge, setSurface } = createBridge();
    const { rerenderSurface } = renderSurface(bridge, placement(true), false);
    await waitFor(() => expect(setSurface).toHaveBeenCalledTimes(1));

    rerenderSurface(placement(true), false);
    rerenderSurface(placement(true), false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(setSurface).toHaveBeenCalledTimes(1);
  });

  test("keeps a page out of every window while no panel shows it", async () => {
    const { bridge, setSurface } = createBridge();
    renderSurface(bridge, placement(false), false);

    await waitFor(() =>
      expect(setSurface).toHaveBeenLastCalledWith({ tabId: TAB_ID, visible: false }),
    );
  });

  test("releases its place when the surface unmounts", async () => {
    const { bridge, setSurface } = createBridge();
    const { unmount } = renderSurface(bridge, placement(true), false);
    await waitFor(() =>
      expect(setSurface).toHaveBeenLastCalledWith({
        tabId: TAB_ID,
        visible: true,
        covered: false,
        bounds: { x: 12, y: 24, width: 640, height: 480 },
      }),
    );

    unmount();

    await waitFor(() =>
      expect(setSurface).toHaveBeenLastCalledWith({ tabId: TAB_ID, visible: false }),
    );
  });
});
