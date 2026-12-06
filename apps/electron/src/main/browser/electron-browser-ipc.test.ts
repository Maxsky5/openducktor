import { describe, expect, test } from "bun:test";
import {
  type BrowserClientMessage,
  type BrowserServerMessage,
  decodeBrowserServerMessage,
  encodeBrowserChannelMessage,
} from "@openducktor/contracts";
import type { BrowserClientSessionInput } from "@openducktor/host";
import { BrowserEngineError } from "@openducktor/host";
import { Effect } from "effect";
import type { JSONType } from "zod";
import type { ElectronBrowserEventEnvelope } from "../../shared/electron-bridge-contract";
import {
  createElectronBrowserIpcController,
  type ElectronBrowserIpcHandler,
  registerElectronBrowserIpc,
} from "./electron-browser-ipc";
import {
  createEngineHarness,
  createTab,
  MAIN_WINDOW_ID,
} from "./electron-browser-engine.test-support";

const TAB_ID = "11111111-1111-4111-8111-111111111111";

const createService = () => {
  const handled: Array<{ clientId: string; message: BrowserClientMessage }> = [];
  const closed: string[] = [];
  const sessions = new Map<string, BrowserClientSessionInput>();
  return {
    handled,
    closed,
    sessions,
    browserService: {
      connectClient: (input: BrowserClientSessionInput) => {
        sessions.set(input.clientId, input);
        return {
          handle: (message: BrowserClientMessage) =>
            Effect.sync(() => {
              handled.push({ clientId: input.clientId, message });
            }),
          close: () => Effect.sync(() => closed.push(input.clientId)),
        };
      },
    },
  };
};

const createSender = (id = 7, zoomFactor = 1) => {
  const sent: ElectronBrowserEventEnvelope[] = [];
  const listeners = new Map<string, Array<() => void>>();
  return {
    sent,
    listeners,
    sender: {
      id,
      isDestroyed: () => false,
      getZoomFactor: () => zoomFactor,
      send: (_channel: string, envelope: ElectronBrowserEventEnvelope) => sent.push(envelope),
      on: (event: string, listener: () => void) =>
        listeners.set(event, [...(listeners.get(event) ?? []), listener]),
      once: (event: string, listener: () => void) =>
        listeners.set(event, [...(listeners.get(event) ?? []), () => listener()]),
    },
  };
};

const hover: BrowserClientMessage = {
  type: "picker_hover",
  tabId: TAB_ID,
  x: 1,
  y: 2,
  width: 400,
};

describe("Electron browser IPC controller", () => {
  test("connects one host client for each renderer client and routes frames", async () => {
    const service = createService();
    const controller = createElectronBrowserIpcController({
      browserService: service.browserService,
      reportDeliveryFailure: () => {},
    });
    const { sender, sent } = createSender();
    controller.connect(sender, "client-a");
    controller.connect(sender, "client-a");
    await Effect.runPromise(
      controller.handleFrame(sender, "client-a", encodeBrowserChannelMessage(hover)),
    );

    expect([...service.sessions.keys()]).toEqual(["electron:7:client-a"]);
    expect(service.handled).toEqual([{ clientId: "electron:7:client-a", message: hover }]);

    const reply: BrowserServerMessage = {
      type: "picker_target",
      tabId: TAB_ID,
      x: 1,
      y: 2,
      target: null,
    };
    service.sessions.get("electron:7:client-a")?.send(reply);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.clientId).toBe("client-a");
    expect(decodeBrowserServerMessage(sent[0]?.frame ?? new Uint8Array())).toEqual(reply);
  });

  test("rejects frames of unconnected clients and bad frames", async () => {
    const service = createService();
    const controller = createElectronBrowserIpcController({
      browserService: service.browserService,
      reportDeliveryFailure: () => {},
    });
    const { sender } = createSender();
    const unconnected = await Effect.runPromiseExit(
      controller.handleFrame(sender, "client-a", encodeBrowserChannelMessage(hover)),
    );
    expect(JSON.stringify(unconnected)).toContain("not connected");
    controller.connect(sender, "client-a");
    const bad = await Effect.runPromiseExit(
      controller.handleFrame(sender, "client-a", new Uint8Array([0, 0, 0, 2, 123, 125])),
    );
    expect(JSON.stringify(bad)).toContain("electron.browser.decode");
  });

  test("closes the clients of a renderer on detach", async () => {
    const service = createService();
    const controller = createElectronBrowserIpcController({
      browserService: service.browserService,
      reportDeliveryFailure: () => {},
    });
    const { sender } = createSender();
    controller.connect(sender, "client-a");
    controller.connect(sender, "client-b");

    await Effect.runPromise(controller.detachClient(7, "client-a"));
    await Effect.runPromise(controller.detachSender(7));
    expect(service.closed).toEqual(["electron:7:client-a", "electron:7:client-b"]);
  });
});

describe("registerElectronBrowserIpc", () => {
  const register = (isMainWindow: (id: number) => boolean) => {
    const handlers = new Map<string, ElectronBrowserIpcHandler>();
    const surfaces: Array<
      [
        number,
        string,
        {
          visible: boolean;
          bounds?: { x: number; y: number; width: number; height: number } | undefined;
        },
      ]
    > = [];
    const focused: Array<[number, string]> = [];
    const pans: Array<[number, string, { x: number; y: number }]> = [];
    const picks: Array<[number, { multiple: boolean; accept: string[] }]> = [];
    const loaded: Array<[number, boolean]> = [];
    const service = createService();
    registerElectronBrowserIpc({
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      controller: createElectronBrowserIpcController({
        browserService: service.browserService,
        reportDeliveryFailure: () => {},
      }),
      engine: {
        isMainWindow,
        setMainWindowLoaded: (id, value) => loaded.push([id, value]),
        setSurface: (senderId, tabId, input) =>
          tabId === "00000000-0000-4000-8000-000000000099"
            ? Effect.fail(
                new BrowserEngineError({
                  code: "tab_not_found",
                  operation: "test",
                  message: "The browser engine has no tab with this ID.",
                  tabId,
                }),
              )
            : Effect.sync(() => {
                surfaces.push([senderId, tabId, input]);
              }),
        setPan: (senderId, tabId, pan) =>
          Effect.sync(() => {
            pans.push([senderId, tabId, pan]);
          }),
        focusPage: (senderId, tabId) =>
          Effect.sync(() => {
            focused.push([senderId, tabId]);
          }),
        capturePage: () => Effect.succeed("data:image/png;base64,AAAA"),
      },
      pickFiles: async (senderId, request) => {
        picks.push([senderId, request]);
        return ["/tmp/a.png"];
      },
      reportLifecycleFailure: () => {},
    });
    const invoke = (
      channel: string,
      sender: ReturnType<typeof createSender>["sender"],
      arg: JSONType,
    ) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`Missing handler for ${channel}.`);
      return handler({ sender }, arg);
    };
    return {
      invoke,
      channels: [...handlers.keys()],
      surfaces,
      focused,
      pans,
      picks,
      service,
      loaded,
    };
  };

  test("refuses every browser channel to a sender that is not an OpenDucktor window", async () => {
    const { invoke, channels, surfaces, focused, picks, loaded, service } = register(() => false);
    const { sender } = createSender();

    expect(channels).not.toHaveLength(0);
    for (const channel of channels) {
      await expect(invoke(channel, sender, "client-a")).rejects.toMatchObject({
        _tag: "ElectronValidationError",
        field: "sender",
      });
    }
    expect([surfaces, focused, picks, loaded, service.handled]).toEqual([[], [], [], [], []]);
  });

  test("a window can show tabs once its renderer connects the browser channel", async () => {
    const { invoke, loaded } = register(() => true);
    const { sender } = createSender();

    await invoke("openducktor:browser:connect", sender, "client-a");

    expect(loaded).toEqual([[sender.id, true]]);
  });

  test("validates and forwards page surfaces, focus, captures, and file dialogs", async () => {
    const { invoke, surfaces, focused, picks } = register(() => true);
    const { sender } = createSender();
    const bounds = { x: 10, y: 20, width: 800, height: 600 };
    await invoke("openducktor:browser:set-surface", sender, {
      tabId: TAB_ID,
      visible: true,
      bounds,
    });
    await invoke("openducktor:browser:set-surface", sender, { tabId: TAB_ID, visible: false });
    const zoomed = createSender(7, 2);
    await invoke("openducktor:browser:set-surface", zoomed.sender, {
      tabId: TAB_ID,
      visible: true,
      bounds,
    });
    await expect(
      invoke("openducktor:browser:set-surface", sender, { tabId: "x", visible: true, bounds }),
    ).rejects.toMatchObject({ field: "request" });
    await expect(
      invoke("openducktor:browser:set-surface", sender, {
        tabId: "00000000-0000-4000-8000-000000000099",
        visible: true,
        bounds,
      }),
    ).rejects.toMatchObject({ message: "The browser engine has no tab with this ID." });
    await invoke("openducktor:browser:focus-page", sender, { tabId: TAB_ID });
    await expect(
      invoke("openducktor:browser:focus-page", sender, { tabId: "x" }),
    ).rejects.toMatchObject({ field: "request" });
    expect(await invoke("openducktor:browser:capture-page", sender, { tabId: TAB_ID })).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(
      await invoke("openducktor:browser:pick-files", sender, { multiple: true, accept: [".png"] }),
    ).toEqual(["/tmp/a.png"]);
    await expect(
      invoke("openducktor:browser:pick-files", sender, { multiple: "yes" }),
    ).rejects.toMatchObject({
      field: "request",
    });
    expect(surfaces).toEqual([
      [7, TAB_ID, { visible: true, bounds }],
      [7, TAB_ID, { visible: false }],
      [7, TAB_ID, { visible: true, bounds: { x: 20, y: 40, width: 1600, height: 1200 } }],
    ]);
    expect(focused).toEqual([[7, TAB_ID]]);
    expect(picks).toEqual([[7, { multiple: true, accept: [".png"] }]]);
  });

  test("resolves a hide that arrives after the engine forgot its tabs, so the handler logs no error", async () => {
    // Electron prints each error that an `ipcMain.handle` handler rejects with. On shutdown each
    // page surface hides its tab after the host stopped and the engine forgot the tab.
    const handlers = new Map<string, ElectronBrowserIpcHandler>();
    const harness = createEngineHarness();
    const service = createService();
    registerElectronBrowserIpc({
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      controller: createElectronBrowserIpcController({
        browserService: service.browserService,
        reportDeliveryFailure: () => {},
      }),
      engine: harness.engine,
      pickFiles: async () => [],
      reportLifecycleFailure: () => {},
    });
    const { sender } = createSender(MAIN_WINDOW_ID);
    const invoke = (request: JSONType) =>
      handlers.get("openducktor:browser:set-surface")!({ sender }, request);
    await createTab(harness, "about:blank");
    await invoke({ tabId: TAB_ID, visible: true, bounds: { x: 0, y: 0, width: 800, height: 600 } });
    Effect.runSync(harness.engine.dispose());

    await expect(invoke({ tabId: TAB_ID, visible: false })).resolves.toBeUndefined();
    await expect(
      invoke({ tabId: TAB_ID, visible: true, bounds: { x: 0, y: 0, width: 800, height: 600 } }),
    ).rejects.toMatchObject({ code: "tab_not_found" });
  });

  test("scales a pan of the strips from renderer CSS px to window DIP", async () => {
    const { invoke, pans } = register(() => true);
    const zoomed = createSender(7, 2);

    await invoke("openducktor:browser:set-pan", zoomed.sender, { tabId: TAB_ID, x: 30, y: 5 });
    await expect(
      invoke("openducktor:browser:set-pan", zoomed.sender, { tabId: TAB_ID, x: "far", y: 0 }),
    ).rejects.toMatchObject({ field: "request" });

    expect(pans).toEqual([[7, TAB_ID, { x: 60, y: 10 }]]);
  });

  test("closes the clients of a renderer that navigates away", async () => {
    const { invoke, service } = register(() => true);
    const renderer = createSender();
    await invoke("openducktor:browser:connect", renderer.sender, "client-a");
    for (const listener of renderer.listeners.get("did-navigate") ?? []) listener();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.closed).toEqual(["electron:7:client-a"]);
  });
});
