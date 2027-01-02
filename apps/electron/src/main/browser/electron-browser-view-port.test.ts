import { describe, expect, test } from "bun:test";
import type electron from "electron";
import { CHROMIUM_PAGE_CLIPPER } from "./electron-browser-page-clipper";
import { createEngineHarness, FakeGuest, FakeView } from "./electron-browser-engine.test-support";
import { createElectronBrowserViewPort, keeperWindowOptions } from "./electron-browser-view-port";

describe("the keeper window of the browser views", () => {
  test("can never take the keyboard focus", () => {
    expect(keeperWindowOptions("darwin")).toMatchObject({ x: 0, y: 0, focusable: false });
  });

  test("stays outside every screen on Linux, which ignores window opacity", () => {
    expect(keeperWindowOptions("linux")).toMatchObject({ x: -1, y: -1 });
  });
});

test("a page that closed itself can leave the view port", () => {
  const page = new FakeGuest(1, createEngineHarness().workspaceSession);
  const container: Partial<electron.View> = { setBounds() {} };
  const viewPort = createElectronBrowserViewPort(CHROMIUM_PAGE_CLIPPER, () => ({
    native: new FakeView(page),
    // SAFETY: this test places no view, so the port only sizes the container.
    container: container as electron.View,
  }));
  const view = viewPort.create("partition");
  page.once("destroyed", () => viewPort.close(view));
  // `window.close()` ends the page, and Electron drops it from its view first.
  page.destroy();
  expect(view.webContents).toBeUndefined();
  expect(page.closed).toBe(0);
});
