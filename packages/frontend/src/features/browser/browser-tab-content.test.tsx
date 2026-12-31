import {
  TEST_RUNNER_ID,
  seedTestRunner,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  type BrowserAnnotationCapture,
  type BrowserClientMessage,
  type BrowserEngineState,
  type BrowserFailure,
  type BrowserServerMessage,
  type BrowserTabSummary,
  decodeBrowserClientMessage,
  encodeBrowserChannelMessage,
} from "@openducktor/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { clickAndSettle } from "@/test-utils/trigger-tooltip";
import type { ReactElement } from "react";
import { browserAnnotationStoreOf } from "@/features/browser-annotations/browser-annotation-store";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  type BrowserBridge,
  type BrowserFrameBridge,
  type ElectronBrowserBridge,
  type ElectronPagePan,
} from "@/lib/shell-bridge";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
  createElectronBrowserBridgeFixture,
} from "@/test-utils/session-panel-fixtures";
import { BrowserLayer } from "./browser-layer";
import {
  type BrowserRuntime,
  BrowserRuntimeProvider,
  type ElectronBrowserRuntime,
  useBrowserRuntime,
} from "./browser-runtime";
import { useBrowserDevToolsStore } from "./browser-devtools-store";
import { BROWSER_TABS_NEED_LOCAL_APP } from "./browser-frame-display";
import { browserRecentPagesOf } from "./browser-recent-pages";
import { browserSurfaceKey, devToolsSurfaceKey } from "./browser-surface-registry";
import { BrowserTabContent } from "./browser-tab-content";

const TAB_ID = browserTabIdFixture(1);
const READY: BrowserEngineState = {
  kind: "ready",
  engine: "electron_webview",
};
const PREVIEW = "http://localhost:61000";

const capture: BrowserAnnotationCapture = {
  page: { url: "http://localhost:3000/", title: "Dev server" },
  selectedText: null,
  elements: [
    {
      tag: "button",
      text: "Go",
      openingTag: '<button id="go">',
      selector: "#go",
      componentChain: null,
      source: null,
      accessible: null,
    },
  ],
  image: null,
};

/** A browser channel that records client messages and lets the test send server messages. */
const createChannelFixture = () => {
  const sent: BrowserClientMessage[] = [];
  let deliver: (message: Uint8Array) => void = () => {};
  let drop: (message: string) => void = () => {};
  return {
    sent,
    connect: async (
      onMessage: (message: Uint8Array) => void,
      onStateChange: (state: "connected" | "disconnected") => void,
      onFailure: (failure: BrowserFailure) => void,
    ) => {
      deliver = onMessage;
      drop = (message) => {
        onFailure({ code: "protocol_error", message });
        onStateChange("disconnected");
      };
      queueMicrotask(() => onStateChange("connected"));
      return {
        send: async (message: Uint8Array) => {
          sent.push(decodeBrowserClientMessage(message));
        },
        close: () => {},
      };
    },
    receive: (message: BrowserServerMessage) => deliver(encodeBrowserChannelMessage(message)),
    /** Ends the connection with a failure, like a socket that the host closed. */
    fail: (message: string) => drop(message),
  };
};

const renderTab = (
  tab: BrowserTabSummary,
  options: {
    engine?: BrowserEngineState;
    withLayer?: boolean;
    frames?: BrowserFrameBridge | null;
    listed?: boolean;
  } = {},
) => {
  const { engine = READY } = options;
  const channel = createChannelFixture();
  const setSurface = mock<ElectronBrowserBridge["setSurface"]>(async () => {});
  let panListener: (pan: ElectronPagePan) => void = () => {};
  const openExternalUrl = mock(async (_url: string) => {});
  const browser: BrowserBridge =
    options.frames === undefined
      ? createElectronBrowserBridgeFixture({
          subscribePan: (listener) => {
            panListener = listener;
            return () => {};
          },
          connect: channel.connect,
          setSurface,
        })
      : { surface: "frame", frames: options.frames };
  const pickerSet = mock(async () => {});
  const navigate = mock(async () => {});
  const start = mock(async () => tab);
  const annotationCapture = mock(async () => capture);
  const setViewport = mock(async () => tab);
  const connection = createTestClientConnection({
    client: {
      browserTabsList: async () => ({ tabs: [tab] }),
      browserStateRead: async () => engine,
      browserPickerSet: pickerSet,
      browserTabNavigate: navigate,
      browserTabStart: start,
      browserAnnotationCapture: annotationCapture,
      browserTabSetViewport: setViewport,
      browserDevToolsOpen: async () => ({ frontendUrl: "devtools://devtools/bundled/app.html" }),
    },
  });
  const shellPlatform = createShellBridgeFixture({ bridge: { openExternalUrl, browser } });
  let runtime: BrowserRuntime | null = null;
  function Probe(): ReactElement | null {
    runtime = useBrowserRuntime();
    return null;
  }
  seedTestRunner(connection.queryClient);
  render(
    withShellPlatform(
      <QueryProvider connection={connection}>
        <BrowserRuntimeProvider>
          <Probe />
          {options.withLayer ? <BrowserLayer /> : null}
          <BrowserTabContent
            tab={options.listed === false ? null : tab}
            isShown
            addressFocusRequest={0}
          />
        </BrowserRuntimeProvider>
      </QueryProvider>,
      shellPlatform,
    ),
  );
  const requireRuntime = (): BrowserRuntime => {
    if (runtime === null) throw new Error("The runtime did not render.");
    return runtime;
  };
  const electronRuntime = (): ElectronBrowserRuntime => {
    const current = requireRuntime();
    if (current.surface !== "electron") throw new Error("The runtime is not the Electron one.");
    return current;
  };
  return {
    connection,
    channel,
    pickerSet,
    navigate,
    start,
    annotationCapture,
    setViewport,
    setSurface,
    /** Sends a pan from the host, as the main process does. */
    pan: (pan: ElectronPagePan) => act(() => panListener(pan)),
    openExternalUrl,
    runtime: requireRuntime,
    electronRuntime,
  };
};

afterEach(() => {
  cleanup();
  useBrowserDevToolsStore.setState({ docks: {} });
});

describe("BrowserTabContent", () => {
  test("shows a selected live page in its slot", async () => {
    const { runtime } = renderTab(createBrowserTabSummaryFixture({ tabId: TAB_ID }));

    await waitFor(() => expect(runtime().store.getSnapshot().engine).toEqual(READY));
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(true);
  });

  test("docks DevTools in the tab, and they open again at the size the user chose", async () => {
    const { runtime } = renderTab(createBrowserTabSummaryFixture({ tabId: TAB_ID }));
    const devTools = await screen.findByRole("button", { name: "DevTools" });

    fireEvent.click(devTools);
    await waitFor(() =>
      expect(runtime().slots.get(devToolsSurfaceKey(TAB_ID))?.visible).toBe(true),
    );
    expect(screen.getByRole("separator", { name: "Resize DevTools" })).toBeTruthy();
    expect(devTools.getAttribute("aria-pressed")).toBe("true");
    act(() => useBrowserDevToolsStore.getState().resize(TAB_ID, 25));

    fireEvent.click(devTools);
    expect(screen.queryByRole("separator", { name: "Resize DevTools" })).toBeNull();
    expect(runtime().slots.get(devToolsSurfaceKey(TAB_ID))).toBeUndefined();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(true);

    fireEvent.click(devTools);
    expect(useBrowserDevToolsStore.getState().docks[TAB_ID]).toEqual({ open: true, size: 25 });
    expect(screen.getByRole("separator", { name: "Resize DevTools" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close DevTools" }));
    expect(screen.queryByRole("separator", { name: "Resize DevTools" })).toBeNull();
    expect(devTools.getAttribute("aria-pressed")).toBe("false");
  });

  test("shows recent pages in place of a blank page, and opens one in the tab", async () => {
    const { runtime, navigate, connection } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID, url: "about:blank", title: null }),
    );
    act(() =>
      browserRecentPagesOf(connection).record(
        createBrowserTabSummaryFixture({
          tabId: browserTabIdFixture(2),
          url: "http://localhost:5173/",
          title: "Dev app",
        }),
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: /Dev app/ }));

    expect(screen.getByText("Open a page")).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        tabId: TAB_ID,
        navigation: { kind: "address", address: "http://localhost:5173/" },
      }),
    );
  });

  test("hides the page while no window can show it", async () => {
    const { runtime } = renderTab(createBrowserTabSummaryFixture({ tabId: TAB_ID }), {
      engine: { kind: "no_window" },
    });

    expect(await screen.findByText("No window can show this page")).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
  });

  test("shows a load error in place of the page and reloads it", async () => {
    const tab = createBrowserTabSummaryFixture({
      tabId: TAB_ID,
      error: {
        kind: "load_failed",
        url: "http://localhost:3000/",
        message: "The connection was refused.",
      },
    });
    const { runtime, navigate } = renderTab(tab);

    const reloadButtons = await screen.findAllByRole("button", { name: /reload/i });
    // The toolbar has a Reload button too. The last one belongs to the error view.
    const errorReload = reloadButtons.at(-1);
    if (!errorReload) throw new Error("The error view has no Reload button.");
    fireEvent.click(errorReload);

    expect(screen.getByText("The connection was refused.")).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        tabId: TAB_ID,
        navigation: { kind: "reload" },
      }),
    );
  });

  test("hides the page of a saved tab until the tab starts", async () => {
    const { runtime } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID, started: false, live: false }),
    );

    expect(await screen.findByText("Opening the page...")).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
  });

  test("shows the start failure of a saved tab, and Reload starts it again", async () => {
    const { start, navigate } = renderTab(
      createBrowserTabSummaryFixture({
        tabId: TAB_ID,
        started: false,
        live: false,
        error: {
          kind: "load_failed",
          url: "http://localhost:3000/",
          message: "This Workspace Session is archived.",
        },
      }),
    );

    const reloadButtons = await screen.findAllByRole("button", { name: /reload/i });
    const errorReload = reloadButtons.at(-1);
    if (!errorReload) throw new Error("The error view has no Reload button.");
    fireEvent.click(errorReload);

    expect(screen.getByText("This Workspace Session is archived.")).toBeTruthy();
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ runnerId: TEST_RUNNER_ID, tabId: TAB_ID }),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  test("shows a channel failure until the channel connects again", async () => {
    const { electronRuntime, channel } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID }),
    );
    await waitFor(() => expect(electronRuntime().channel.status()).toBe("connected"));

    act(() => channel.fail("The host closed the browser channel."));

    expect(
      await screen.findByText(
        "The page connection failed: The host closed the browser channel. OpenDucktor tries again.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  test("picks an element and saves its annotation for the tab owner", async () => {
    const { electronRuntime, channel, pickerSet, annotationCapture, connection } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID }),
    );
    await waitFor(() => expect(electronRuntime().channel.status()).toBe("connected"));
    const overlayHost = document.createElement("div");
    document.body.append(overlayHost);
    act(() => {
      electronRuntime().overlays.register(browserSurfaceKey(TAB_ID), overlayHost);
    });

    fireEvent.click(screen.getByRole("button", { name: "Annotate" }));
    await waitFor(() =>
      expect(pickerSet).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        tabId: TAB_ID,
        enabled: true,
      }),
    );
    const picker = await screen.findByTestId("browser-picker-overlay");
    spyOn(picker, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    const target = (nodeRef: string, x: number) =>
      act(() =>
        channel.receive({
          type: "picker_target",
          tabId: TAB_ID,
          x,
          y: 40,
          target: { nodeRef, box: { x: 10, y: 20, width: 80, height: 30 }, label: "button" },
        }),
      );
    // The pointer moved on from the last element that the host found, and the click comes first.
    target("node-6", 15);
    fireEvent.click(picker, { clientX: 30, clientY: 40 });
    expect(channel.sent.at(-1)).toEqual({
      type: "picker_hover",
      tabId: TAB_ID,
      x: 30,
      y: 40,
      width: 400,
    });
    expect(screen.queryByRole("textbox", { name: "Annotation comment" })).toBeNull();
    target("node-7", 30);
    fireEvent.change(await screen.findByRole("textbox", { name: "Annotation comment" }), {
      target: { value: "Make it blue" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(annotationCapture).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        tabId: TAB_ID,
        nodeRefs: ["node-7"],
      }),
    );
    await waitFor(() =>
      expect(
        Object.values(browserAnnotationStoreOf(connection).getState().annotationsByOwner)
          .flat()
          .map((annotation) => annotation.comment),
      ).toEqual(["Make it blue"]),
    );
    overlayHost.remove();
  });
});

describe("BrowserTabContent page size", () => {
  test.each([
    { viewport: { width: 1280, height: null } },
    { viewport: null, fitSize: { width: 1280, height: 900 } },
  ])("maps picker points and boxes on a panned page with size %j", async (size) => {
    const { electronRuntime, channel, pan } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID, ...size }),
    );
    await waitFor(() => expect(electronRuntime().channel.status()).toBe("connected"));
    const overlayHost = document.createElement("div");
    document.body.append(overlayHost);
    act(() => {
      electronRuntime().overlays.register(browserSurfaceKey(TAB_ID), overlayHost);
    });
    pan({ tabId: TAB_ID, x: 300, y: 20 });

    fireEvent.click(screen.getByRole("button", { name: "Annotate" }));
    const picker = await screen.findByTestId("browser-picker-overlay");
    spyOn(picker, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    fireEvent.click(picker, { clientX: 30, clientY: 40 });
    expect(channel.sent.at(-1)).toEqual({
      type: "picker_hover",
      tabId: TAB_ID,
      x: 330,
      y: 60,
      width: 1280,
    });
    act(() =>
      channel.receive({
        type: "picker_target",
        tabId: TAB_ID,
        x: 330,
        y: 60,
        target: { nodeRef: "node-1", box: { x: 310, y: 50, width: 80, height: 30 }, label: "a" },
      }),
    );

    const target = await screen.findByTestId("browser-picker-target");
    expect([target.style.left, target.style.top]).toEqual(["10px", "30px"]);
    overlayHost.remove();
  });

  test("an overlay beside a narrow page leaves the live page, and an overlay over it covers it", async () => {
    const { setSurface } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID, viewport: { width: 390, height: null } }),
      { withLayer: true },
    );
    const slot = document.querySelector<HTMLElement>(`[data-browser-tab-id="${TAB_ID}"]`);
    if (slot === null) throw new Error("The page slot did not render.");
    spyOn(slot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 600));
    await waitFor(() =>
      expect(setSurface).toHaveBeenCalledWith(expect.objectContaining({ visible: true })),
    );
    const overlay = document.createElement("div");
    overlay.setAttribute("data-page-occluder", "");
    let left = 420;
    overlay.getBoundingClientRect = () => new DOMRect(left, 100, 60, 60);
    try {
      // The 390 px page leaves the slot empty from x 390 to 500, where the overlay sits.
      await act(async () => {
        document.body.append(overlay);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(screen.queryByTestId("browser-page-snapshot")).toBeNull();
      expect(setSurface).not.toHaveBeenCalledWith(expect.objectContaining({ covered: true }));

      left = 300;
      // The capture, the image load, and the overlay frames all settle inside one act.
      await act(async () => {
        overlay.remove();
        document.body.append(overlay);
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      expect(screen.getByTestId("browser-page-snapshot")).toBeTruthy();
    } finally {
      await act(async () => {
        overlay.remove();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    }
  });

  test("sets the page size that the user chooses in the toolbar", async () => {
    const { setViewport } = renderTab(createBrowserTabSummaryFixture({ tabId: TAB_ID }));

    fireEvent.click(screen.getByRole("button", { name: "Page size" }));
    const sizes = within(await screen.findByRole("list", { name: "Common sizes" }));
    await clickAndSettle(sizes.getByRole("button", { name: /^Laptop/ }));

    await waitFor(() =>
      expect(setViewport).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        tabId: TAB_ID,
        viewport: { width: 1280, height: null },
      }),
    );
    // The trigger gets the focus back and opens its tooltip. Wait for it, so its updates run in act.
    await screen.findByRole("tooltip");
  });
});

describe("BrowserTabContent in the web runner", () => {
  const frames: BrowserFrameBridge = {
    source: async () => ({ kind: "preview", origin: PREVIEW }),
  };

  test("offers to open a site that refuses frames in the browser of the user", async () => {
    const { runtime, openExternalUrl } = renderTab(
      createBrowserTabSummaryFixture({
        page: "frame",
        tabId: TAB_ID,
        started: false,
        url: "https://github.com/",
        error: {
          kind: "frame_refused",
          url: "https://github.com/",
          message: "github.com does not let other sites show its pages in a frame.",
        },
      }),
      { frames },
    );

    fireEvent.click(await screen.findByRole("button", { name: "Open in browser" }));

    expect(screen.getByText("This site cannot show in a tab")).toBeTruthy();
    expect(openExternalUrl).toHaveBeenCalledWith("https://github.com/");
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
  });

  test("keeps the toolbar in place and the page hidden until the host lists a new tab", async () => {
    const { runtime } = renderTab(
      createBrowserTabSummaryFixture({
        page: "frame",
        tabId: TAB_ID,
        started: false,
        url: "about:blank",
      }),
      { frames, withLayer: true, listed: false },
    );

    expect((await screen.findByLabelText("Address")).getAttribute("placeholder")).toBe(
      "Type a web address",
    );
    expect(screen.queryByRole("group", { name: "Browser controls" })).toBeNull();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))).toBeUndefined();
  });

  test("a live tab keeps navigation unavailable until the page attaches", async () => {
    renderTab(
      createBrowserTabSummaryFixture({
        tabId: TAB_ID,
        page: "host",
        live: false,
        started: false,
        url: "about:blank",
      }),
      { frames },
    );
    expect((await screen.findByLabelText("Address")).closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "DevTools" })).toBeNull();
  });

  test("shows the new tab page in place of a blank iframe", async () => {
    const { runtime } = renderTab(
      createBrowserTabSummaryFixture({
        page: "frame",
        tabId: TAB_ID,
        started: false,
        url: "about:blank",
      }),
      { frames },
    );

    expect(
      await screen.findByText("The pages that you open in this workspace show here."),
    ).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
  });

  test("says why an app on another machine cannot show pages", async () => {
    const { runtime } = renderTab(
      createBrowserTabSummaryFixture({ tabId: TAB_ID, page: "frame", started: false }),
      { frames: null },
    );

    expect(await screen.findByText(BROWSER_TABS_NEED_LOCAL_APP)).toBeTruthy();
    expect(runtime().slots.get(browserSurfaceKey(TAB_ID))?.visible).toBe(false);
  });
});
