import type { BrowserViewport } from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";
import { BROWSER_WHEEL_PAN_BINDING } from "@openducktor/host";
import { Effect } from "effect";
import {
  createEngineHarness,
  createTab,
  FakeGuest,
  FakePopupWindow,
  MAIN_WINDOW_ID,
  surface,
  TAB_ID,
} from "./electron-browser-engine.test-support";

const DESKTOP: BrowserViewport = { width: 1280, height: null };

/** The page reports a horizontal wheel delta in page CSS px that it did not use. */
const wheelPan = (harness: ReturnType<typeof createEngineHarness>, deltaX: number): void => {
  harness
    .page()
    .debugger.emitEvent(
      "Runtime.bindingCalled",
      { name: BROWSER_WHEEL_PAN_BINDING, payload: String(deltaX) },
      "",
    );
};

describe("Electron browser engine page size", () => {
  const PANEL = { x: 900, y: 40, width: 500, height: 612 };

  test("a viewport wins over the page area, and a free height follows the area", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    const view = harness.view();
    // No panel showed the tab yet, so the page has the desktop height.
    expect(harness.viewPort.pageSizes.get(view)).toEqual({ width: 1280, height: 800 });

    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    expect(harness.viewPort.placed.at(-1)).toMatchObject({
      box: PANEL,
      page: { width: 1280, height: 612 },
    });
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, { ...PANEL, width: 300 })),
    );
    expect(harness.viewPort.placed.at(-1)?.page).toEqual({ width: 1280, height: 612 });

    // A hidden tab keeps its size, also while it draws in the keeper.
    await Effect.runPromise(harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(false)));
    expect(harness.viewPort.pageSizes.get(view)).toEqual({ width: 1280, height: 612 });
    await Effect.runPromise(Effect.scoped(harness.engine.holdWake(TAB_ID)));
    expect(harness.viewPort.kept).toEqual([view]);
    expect(harness.viewPort.pageSizes.get(view)).toEqual({ width: 1280, height: 612 });
  });

  test("a page keeps its viewport across navigations", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, { width: 390, height: 844 });
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );

    harness.page().emit("did-navigate", { preventDefault: () => {} }, "https://other.example/");
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );

    expect(harness.viewPort.placed.at(-1)?.page).toEqual({ width: 390, height: 844 });
  });

  test("setViewport reports a change of the page size, and a cleared viewport fits the area", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    const set = (viewport: BrowserViewport | null) =>
      Effect.runPromise(harness.engine.setViewport(TAB_ID, viewport));

    expect(await set({ width: 1280, height: 612 })).toBe(false);
    expect(await set({ width: 390, height: null })).toBe(true);
    expect(harness.viewPort.placed.at(-1)?.page).toEqual({ width: 390, height: 612 });
    expect(await set(null)).toBe(true);
    expect(harness.viewPort.placed.at(-1)?.page).toEqual({ width: 500, height: 612 });
  });

  test("pans by the wheel deltas that the page did not use, inside the page edges", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    const panBy = (deltaX: number) => wheelPan(harness, deltaX);

    panBy(-50);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 0, y: 0 });
    panBy(300);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 300, y: 0 });
    // The page is 1280 wide in a 500 px area, so the pan stops at 780.
    panBy(10_000);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 780, y: 0 });
    panBy(10);
    expect(harness.pans.map(({ pan }) => pan.x)).toEqual([0, 300, 780]);
    expect(
      harness.pans.every(({ windowId, tabId }) => windowId === MAIN_WINDOW_ID && tabId === TAB_ID),
    ).toBe(true);

    // A wider area keeps the pan inside the page.
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, { ...PANEL, width: 1000 })),
    );
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 280, y: 0 });
  });

  test("converts page CSS px of a zoomed page to DIP", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    harness.page().zoomFactor = 1.5;

    wheelPan(harness, 100);

    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 150, y: 0 });
  });

  test("reveal pans by the least distance that shows the box, also for a hidden tab", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, { width: 1280, height: 1600 });
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    const reveal = (x: number, y: number) =>
      Effect.runPromise(
        harness.engine.panels?.reveal(TAB_ID, { x, y, width: 42, height: 42 }) ?? Effect.void,
      );

    await reveal(100, 100);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 0, y: 0 });
    await reveal(1079, 900);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 621, y: 330 });
    await reveal(200, 400);
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 200, y: 330 });

    await Effect.runPromise(harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(false)));
    await reveal(0, 0);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 0, y: 0 });
  });

  test("a pan that the page edges stop places nothing", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    const placements = harness.viewPort.placed.length;

    wheelPan(harness, -50);
    await Effect.runPromise(
      harness.engine.panels?.reveal(TAB_ID, { x: 10, y: 10, width: 42, height: 42 }) ?? Effect.void,
    );

    expect(harness.viewPort.placed).toHaveLength(placements);
  });

  test("a hidden tab pans to an action point in the area of its next show", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );
    await Effect.runPromise(harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(false)));

    await Effect.runPromise(
      harness.engine.panels?.reveal(TAB_ID, { x: 1079, y: 279, width: 42, height: 42 }) ??
        Effect.void,
    );
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, { ...PANEL, width: 1000 })),
    );

    // The 1000 px area of this show needs a pan of 121 to show x 1079 to 1121.
    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 121, y: 0 });
  });

  test("an action before the first show pans the first placement to the action point", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);

    await Effect.runPromise(
      harness.engine.panels?.reveal(TAB_ID, { x: 1079, y: 279, width: 42, height: 42 }) ??
        Effect.void,
    );
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );

    // The 500 px area shows the point at x 1079 to 1121 of the 1280 px page.
    expect(harness.viewPort.placed[0]?.pan).toEqual({ x: 621, y: 0 });
  });

  test("a strip pan from the window stays inside the page", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, DESKTOP);
    await Effect.runPromise(
      harness.engine.setSurface(MAIN_WINDOW_ID, TAB_ID, surface(true, PANEL)),
    );

    await Effect.runPromise(harness.engine.setPan(MAIN_WINDOW_ID, TAB_ID, { x: 5000, y: 40 }));

    expect(harness.viewPort.placed.at(-1)?.pan).toEqual({ x: 780, y: 0 });
    expect(harness.pans.at(-1)?.pan).toEqual({ x: 780, y: 0 });

    // A drag past the edge moves nothing, so it places nothing.
    const placements = harness.viewPort.placed.length;
    await Effect.runPromise(harness.engine.setPan(MAIN_WINDOW_ID, TAB_ID, { x: 6000, y: 0 }));
    expect(harness.viewPort.placed).toHaveLength(placements);
  });

  test("a panel popup copies the viewport of its opener, and a popup window gets none", async () => {
    const harness = createEngineHarness();
    await createTab(harness, undefined, { width: 390, height: 844 });
    const opener = harness.page();

    opener.windowOpenHandler?.({ url: "https://docs.example/", disposition: "foreground-tab" });
    const popup = harness.events.at(-1);
    if (popup?.type !== "popup_opened") throw new Error("Expected a popup.");
    expect(popup.viewport).toEqual({ width: 390, height: 844 });
    await harness.flush();
    expect(harness.viewPort.pageSizes.get(harness.view())).toEqual({ width: 390, height: 844 });

    opener.windowOpenHandler?.({ url: "https://auth.example/login", disposition: "new-window" });
    const window = new FakePopupWindow(new FakeGuest(300, harness.workspaceSession));
    opener.emit("did-create-window", window, { url: "https://auth.example/login" });
    await harness.flush();
    const popupWindow = harness.events.findLast((event) => event.type === "popup_opened");
    if (popupWindow?.type !== "popup_opened") throw new Error("Expected a popup window.");
    expect(popupWindow.viewport).toBeNull();
    const refused = await Effect.runPromise(
      Effect.flip(harness.engine.setViewport(popupWindow.tabId, DESKTOP)),
    );
    expect(refused).toMatchObject({ code: "unsupported" });
  });
});
