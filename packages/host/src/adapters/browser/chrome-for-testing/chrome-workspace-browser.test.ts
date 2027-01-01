import { createTabDownloads } from "./chrome-downloads";
import { z } from "zod";
import { join } from "node:path";
import { writeFile, readFile } from "node:fs/promises";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { BrowserEngineEvent, CdpPayload } from "../../../ports/browser-engine-port";
import { CHROME_PAGE_BINDING, chromePageAnswerExpression } from "./chrome-page-script";
import { startChromeWorkspaceBrowser } from "./chrome-workspace-browser";
import { createFakeChrome, type FakeChrome, settle } from "./test-support/fake-chrome";

const TAB_ID = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "http://localhost:3000";
const DESKTOP = { width: 1280, height: null };

const start = async () => {
  const fake = createFakeChrome();
  const events: BrowserEngineEvent[] = [];
  let unexpectedExits = 0;
  const browser = await Effect.runPromise(
    startChromeWorkspaceBrowser({
      workspaceId: "acme",
      chrome: fake.chrome,
      files: createTabDownloads(),
      emit: (event) => events.push(event),
      onUnexpectedExit: () => {
        unexpectedExits += 1;
      },
    }),
  );
  return { fake, events, browser, unexpectedExits: () => unexpectedExits };
};

/** Reports a call of the page script binding from an execution context of `S1`. */
const callBinding = (fake: FakeChrome, message: CdpPayload, executionContextId = 7) =>
  fake.emit(
    "Runtime.bindingCalled",
    { name: CHROME_PAGE_BINDING, payload: JSON.stringify(message), executionContextId },
    "S1",
  );

/** Reports the main world of a frame in `S1`. */
const createContext = (fake: FakeChrome, id: number, origin: string, frameId: string) =>
  fake.emit(
    "Runtime.executionContextCreated",
    { context: { id, name: "", origin, auxData: { frameId, isDefault: true } } },
    "S1",
  );

/** Opens one tab on `T1` with the engine session `S1`, at a page of `ORIGIN`. */
const startWithTab = async () => {
  const started = await start();
  await Effect.runPromise(started.browser.createTab(TAB_ID, `${ORIGIN}/`, DESKTOP));
  createContext(started.fake, 7, ORIGIN, "T1");
  started.events.length = 0;
  return started;
};

describe("startChromeWorkspaceBrowser", () => {
  test("sets up browser-level auto-attach and stages downloads", async () => {
    const { fake } = await start();
    expect(fake.sent("Target.setAutoAttach")[0]?.params).toEqual({
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: "page" }],
    });
    expect(fake.sent("Browser.setDownloadBehavior")[0]?.params).toEqual({
      behavior: "allowAndName",
      eventsEnabled: true,
      downloadPath: expect.any(String),
    });
  });

  test.each(["T1", "subframe"])(
    "a finished download from %s belongs to its tab until close",
    async (frameId) => {
      const { fake, browser, events } = await startWithTab();
      const directory = z
        .string()
        .parse(fake.sent("Browser.setDownloadBehavior")[0]?.params?.downloadPath);
      const guid = crypto.randomUUID();
      try {
        if (frameId === "subframe") fake.emit("Page.frameAttached", { frameId }, "S1");
        fake.emit("Browser.downloadWillBegin", {
          frameId,
          guid,
          suggestedFilename: "result.txt",
          url: ORIGIN + "/result.txt",
        });
        const updates = () =>
          events.flatMap((event) => (event.type === "download_updated" ? [event.download] : []));
        expect(updates()[0]?.file).toBeUndefined();
        await writeFile(join(directory, guid), "ok");
        fake.emit("Browser.downloadProgress", {
          guid,
          totalBytes: 2,
          receivedBytes: 2,
          state: "completed",
        });
        await expect.poll(() => updates().at(-1)?.state).toBe("completed");
        const file = updates().at(-1)?.file;
        if (!file) throw new Error("A completed download must have a file.");
        const path = join(file.rootPath, file.relativePath);
        expect(file.relativePath).toBe("result.txt");
        expect(await readFile(path, "utf8")).toBe("ok");
        await Effect.runPromise(browser.closeTab(TAB_ID));
        await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await Effect.runPromise(browser.stop());
      }
    },
  );

  test("createTab prepares a blank page in a new window before it loads the URL", async () => {
    const { fake, events, browser } = await start();

    await Effect.runPromise(browser.createTab(TAB_ID, `${ORIGIN}/app`, null));
    await settle();

    expect(fake.sent("Target.createTarget")[0]?.params).toEqual({
      url: "about:blank",
      newWindow: true,
      width: 1280,
      height: 800,
    });
    const s1 = fake.commands.filter((command) => command.sessionId === "S1").map((c) => c.method);
    expect(s1).toEqual([
      "Page.enable",
      "Runtime.enable",
      "Security.enable",
      "Network.enable",
      "Security.setOverrideCertificateErrors",
      "Runtime.addBinding",
      "Page.addScriptToEvaluateOnNewDocument",
      "Runtime.runIfWaitingForDebugger",
      // A page without a viewport gets the default size, not its window size with the frame.
      "Emulation.setDeviceMetricsOverride",
      "Page.navigate",
    ]);
    expect(fake.sent("Page.navigate")[0]?.params).toEqual({ url: `${ORIGIN}/app` });
    expect(events).toEqual([{ type: "tab_attached", tabId: TAB_ID }]);
    expect(browser.liveTabCount()).toBe(1);
  });

  test("restarts the history when the first page has its content, so Back skips the blank start page", async () => {
    const { fake, browser } = await start();
    await Effect.runPromise(browser.createTab(TAB_ID, `${ORIGIN}/app`, null));
    const frame = (url: string) => ({ frame: { id: "T1", loaderId: "L", url } });

    fake.emit("Page.frameNavigated", frame("about:blank"), "S1");
    fake.emit("Page.domContentEventFired", { timestamp: 1 }, "S1");
    await settle();
    expect(fake.sent("Page.resetNavigationHistory")).toEqual([]);

    fake.emit("Page.frameNavigated", frame(`${ORIGIN}/app`), "S1");
    fake.emit("Page.domContentEventFired", { timestamp: 2 }, "S1");
    fake.emit("Page.frameNavigated", frame(`${ORIGIN}/next`), "S1");
    fake.emit("Page.domContentEventFired", { timestamp: 3 }, "S1");
    await settle();
    expect(fake.sent("Page.resetNavigationHistory").map((c) => c.sessionId)).toEqual(["S1"]);
  });

  test("a page that a tab opens becomes a popup tab that keeps its opener", async () => {
    const { fake, events } = await startWithTab();

    const popup = fake.attachPage({ openerId: "T1", canAccessOpener: true });
    await settle();

    const opened = events[0];
    expect(opened).toMatchObject({
      type: "popup_opened",
      openerTabId: TAB_ID,
      url: "about:blank",
      surface: "panel",
      keepsOpener: true,
      viewport: DESKTOP,
    });
    const popupTabId = opened?.type === "popup_opened" ? opened.tabId : "";
    expect(popupTabId).toMatch(/^[0-9a-f-]{36}$/);
    expect(events[1]).toEqual({ type: "tab_attached", tabId: popupTabId });
    expect(
      fake.sent("Runtime.runIfWaitingForDebugger").some((c) => c.sessionId === popup.sessionId),
    ).toBe(true);
  });

  test("a tab with a viewport gets its page size before its first page loads", async () => {
    const { fake, browser } = await start();

    await Effect.runPromise(
      browser.createTab(TAB_ID, `${ORIGIN}/app`, { width: 390, height: 844 }),
    );
    await settle();

    const s1 = fake.commands.filter((command) => command.sessionId === "S1").map((c) => c.method);
    expect(s1.indexOf("Emulation.setDeviceMetricsOverride")).toBeLessThan(
      s1.indexOf("Page.navigate"),
    );
    expect(fake.sent("Emulation.setDeviceMetricsOverride")[0]?.params).toEqual({
      width: 390,
      height: 844,
      deviceScaleFactor: 0,
      mobile: false,
    });
  });

  test("setViewport changes the page size on the engine session and reports a change", async () => {
    const { fake, browser } = await startWithTab();
    const overrides = () =>
      fake.sent("Emulation.setDeviceMetricsOverride").map((command) => command.params);

    // The tab starts 1280 wide with the default height of 800.
    expect(overrides()).toEqual([
      { width: 1280, height: 800, deviceScaleFactor: 0, mobile: false },
    ]);
    expect(await Effect.runPromise(browser.setViewport(TAB_ID, { width: 1280, height: 800 }))).toBe(
      false,
    );
    expect(await Effect.runPromise(browser.setViewport(TAB_ID, { width: 390, height: null }))).toBe(
      true,
    );
    expect(overrides().at(-1)).toEqual({
      width: 390,
      height: 800,
      deviceScaleFactor: 0,
      mobile: false,
    });
    expect(fake.sent("Emulation.setDeviceMetricsOverride").at(-1)?.sessionId).toBe("S1");
    // Fit panel gives the default size of 1280 × 800 again.
    expect(await Effect.runPromise(browser.setViewport(TAB_ID, null))).toBe(true);
    expect(overrides().at(-1)).toEqual({
      width: 1280,
      height: 800,
      deviceScaleFactor: 0,
      mobile: false,
    });
    expect(fake.sent("Emulation.clearDeviceMetricsOverride")).toEqual([]);
  });

  test("a popup tab gets the page size of its opener before its page runs", async () => {
    const { fake } = await startWithTab();

    const popup = fake.attachPage({ openerId: "T1", canAccessOpener: false });
    await settle();

    const commands = fake.commands
      .filter((command) => command.sessionId === popup.sessionId)
      .map((command) => command.method);
    expect(commands.indexOf("Emulation.setDeviceMetricsOverride")).toBeGreaterThan(-1);
    expect(commands.indexOf("Emulation.setDeviceMetricsOverride")).toBeLessThan(
      commands.indexOf("Runtime.runIfWaitingForDebugger"),
    );
    expect(
      fake
        .sent("Emulation.setDeviceMetricsOverride")
        .find((command) => command.sessionId === popup.sessionId)?.params,
    ).toEqual({ width: 1280, height: 800, deviceScaleFactor: 0, mobile: false });
  });

  test("a noopener popup opens as a tab without the opener link", async () => {
    const { fake, events } = await startWithTab();

    fake.attachPage({ openerId: "T1", canAccessOpener: false, url: `${ORIGIN}/help` });
    await settle();

    expect(events[0]).toMatchObject({
      type: "popup_opened",
      url: `${ORIGIN}/help`,
      keepsOpener: false,
      viewport: DESKTOP,
    });
  });

  test("a popup without an opener tab closes", async () => {
    const { fake, events } = await startWithTab();

    const orphan = fake.attachPage({ openerId: "T99" });
    await settle();

    expect(events).toEqual([]);
    expect(fake.sent("Target.closeTarget")[0]?.params).toEqual({ targetId: orphan.targetId });
  });

  test("createTab fails with the reason when the page cannot start", async () => {
    const { fake, events, browser } = await start();
    fake.respond("Runtime.runIfWaitingForDebugger", () => Promise.reject(new Error("No session.")));

    const failure = await Effect.runPromise(
      Effect.flip(browser.createTab(TAB_ID, `${ORIGIN}/`, null)),
    );

    expect(failure.message).toContain("No session.");
    expect(events).toEqual([]);
    expect(browser.liveTabCount()).toBe(0);
  });

  test("closeTab closes the page", async () => {
    const { fake, events, browser } = await startWithTab();

    await Effect.runPromise(browser.closeTab(TAB_ID));
    fake.emit("Target.detachedFromTarget", { sessionId: "S1", targetId: "T1" });

    expect(fake.sent("Target.closeTarget")[0]?.params).toEqual({ targetId: "T1" });
    expect(events).toEqual([]);
    expect(browser.knowsTab(TAB_ID)).toBe(false);
  });

  test("a page that closes by itself reports tab_ended until the host closes it", async () => {
    const { fake, events, browser } = await startWithTab();

    fake.emit("Target.detachedFromTarget", { sessionId: "S1", targetId: "T1" });

    expect(events).toEqual([{ type: "tab_ended", tabId: TAB_ID }]);
    expect(browser.liveTabCount()).toBe(0);
    expect(browser.knowsTab(TAB_ID)).toBe(true);

    await Effect.runPromise(browser.closeTab(TAB_ID));

    expect(fake.sent("Target.closeTarget")).toEqual([]);
    expect(browser.knowsTab(TAB_ID)).toBe(false);
  });

  test("an unexpected Chrome exit detaches each tab for Retry", async () => {
    const started = await startWithTab();

    started.fake.exit();

    expect(started.events).toEqual([
      { type: "tab_detached", tabId: TAB_ID, error: expect.stringContaining("Retry") },
    ]);
    expect(started.unexpectedExits()).toBe(1);
  });

  test("stops a main-frame navigation to another scheme and reports the scheme", async () => {
    const { fake, events } = await startWithTab();

    fake.emit("Page.frameStartedNavigating", { frameId: "F2", url: "mailto:a@b.test" }, "S1");
    fake.emit("Page.frameStartedNavigating", { frameId: "T1", url: `${ORIGIN}/next` }, "S1");
    fake.emit("Page.frameStartedNavigating", { frameId: "T1", url: "about:blank" }, "S1");
    fake.emit("Page.frameStartedNavigating", { frameId: "T1", url: "mailto:a@b.test" }, "S1");
    await settle();

    expect(events).toEqual([{ type: "scheme_refused", tabId: TAB_ID, scheme: "mailto" }]);
    expect(fake.sent("Page.stopLoading").map((c) => c.sessionId)).toEqual(["S1"]);
  });

  test("a certificate error waits for one answer", async () => {
    const { fake, events } = await startWithTab();

    fake.emit(
      "Security.certificateError",
      { eventId: 4, errorType: "ERR_CERT_AUTHORITY_INVALID", requestURL: "https://dev.test:8443/" },
      "S1",
    );
    const event = events[0];
    expect(event).toMatchObject({
      type: "certificate_error",
      tabId: TAB_ID,
      url: "https://dev.test:8443/",
      host: "dev.test",
      error: "ERR_CERT_AUTHORITY_INVALID",
    });
    if (event?.type !== "certificate_error") throw new Error("No certificate error.");
    event.respond(true);
    event.respond(false);
    await settle();

    expect(fake.sent("Security.handleCertificateError").map((c) => c.params)).toEqual([
      { eventId: 4, action: "continue" },
    ]);
  });

  test("a permission request saves the answer for the origin, then lets the page call continue", async () => {
    const { fake, events } = await startWithTab();

    callBinding(fake, { type: "permission", requestId: 3, permission: "clipboard_read" });
    const event = events[0];
    expect(event).toMatchObject({
      type: "permission_requested",
      tabId: TAB_ID,
      origin: ORIGIN,
      permission: "clipboard_read",
    });
    if (event?.type !== "permission_requested") throw new Error("No permission request.");
    event.respond(true);
    await settle();

    const setPermission = fake.sent("Browser.setPermission");
    expect(setPermission.map((c) => [c.sessionId, c.params])).toEqual([
      [
        "",
        {
          permission: { name: "clipboard-read" },
          setting: "granted",
          origin: ORIGIN,
          embeddedOrigin: ORIGIN,
        },
      ],
    ]);
    const answer = fake.sent("Runtime.evaluate").at(-1);
    expect(answer).toEqual({
      method: "Runtime.evaluate",
      sessionId: "S1",
      params: { expression: chromePageAnswerExpression(3), contextId: 7 },
    });
  });

  test("a frame of another origin asks for its own origin inside the top-level origin", async () => {
    const { fake, events } = await startWithTab();
    const frameOrigin = "http://localhost:3001";
    createContext(fake, 9, frameOrigin, "F2");

    callBinding(fake, { type: "permission", requestId: 2, permission: "camera" }, 9);
    const event = events[0];
    expect(event).toMatchObject({ type: "permission_requested", origin: frameOrigin });
    if (event?.type !== "permission_requested") throw new Error("No permission request.");
    event.respond(true);
    await settle();

    expect(fake.sent("Browser.setPermission").map((c) => c.params)).toEqual([
      {
        permission: { name: "camera" },
        setting: "granted",
        origin: ORIGIN,
        embeddedOrigin: frameOrigin,
      },
    ]);
    expect(fake.sent("Runtime.evaluate").at(-1)?.params).toEqual({
      expression: chromePageAnswerExpression(2),
      contextId: 9,
    });
  });

  test("a reset sets the permissions of a site back to prompt and stops its notifications", async () => {
    const { fake, events, browser } = await startWithTab();
    const ask = (requestId: number, permission: string) => {
      callBinding(fake, { type: "permission", requestId, permission });
      const request = events.at(-1);
      if (request?.type !== "permission_requested") throw new Error("No permission request.");
      request.respond(true);
    };
    ask(1, "notifications");
    ask(2, "camera");
    await settle();
    events.length = 0;

    await Effect.runPromise(browser.revokeSitePermissions(ORIGIN, "notifications"));
    callBinding(fake, { type: "notification", title: "Done", body: "" });
    await Effect.runPromise(browser.revokeSitePermissions(ORIGIN, null));
    await Effect.runPromise(browser.revokeSitePermissions(ORIGIN, null));

    expect(events).toEqual([]);
    expect(
      fake
        .sent("Browser.setPermission")
        .slice(2)
        .map((c) => c.params),
    ).toEqual([
      {
        permission: { name: "notifications" },
        setting: "prompt",
        origin: ORIGIN,
        embeddedOrigin: ORIGIN,
      },
      { permission: { name: "camera" }, setting: "prompt", origin: ORIGIN, embeddedOrigin: ORIGIN },
    ]);
  });

  test("a frame request ends with its document, and a late answer grants nothing", async () => {
    const { fake, events } = await startWithTab();
    const frameOrigin = "http://localhost:3001";
    createContext(fake, 2, frameOrigin, "F2");
    callBinding(fake, { type: "permission", requestId: 5, permission: "geolocation" }, 2);
    const request = events[0];
    if (request?.type !== "permission_requested") throw new Error("No permission request.");
    let endedEarly = false;
    request.onEnded(() => {
      endedEarly = true;
    });

    fake.emit("Runtime.executionContextDestroyed", { executionContextId: 2 }, "S1");
    let endedLate = false;
    request.onEnded(() => {
      endedLate = true;
    });
    request.respond(true);
    await settle();

    expect([endedEarly, endedLate]).toEqual([true, true]);
    expect(fake.sent("Browser.setPermission")).toEqual([]);
    expect(
      fake.sent("Runtime.evaluate").filter((command) => command.params?.contextId === 2),
    ).toEqual([]);
  });

  test("a page that clears its contexts or closes ends its waiting requests", async () => {
    const { fake, events } = await startWithTab();
    const ask = (requestId: number, executionContextId = 7) => {
      const before = events.length;
      callBinding(
        fake,
        { type: "permission", requestId, permission: "camera" },
        executionContextId,
      );
      expect(events.length).toBe(before + 1);
      const request = events.at(-1);
      if (request?.type !== "permission_requested") throw new Error("No permission request.");
      let ended = false;
      request.onEnded(() => {
        ended = true;
      });
      return () => ended;
    };

    const cleared = ask(1);
    fake.emit("Runtime.executionContextsCleared", {}, "S1");
    createContext(fake, 8, ORIGIN, "T1");
    const closed = ask(2, 8);
    fake.emit("Target.detachedFromTarget", { sessionId: "S1", targetId: "T1" });

    expect([cleared(), closed()]).toEqual([true, true]);
  });

  test("a reset right after an answer reaches Chrome after the grant", async () => {
    const { fake, events, browser } = await startWithTab();
    callBinding(fake, { type: "permission", requestId: 1, permission: "camera" });
    const request = events[0];
    if (request?.type !== "permission_requested") throw new Error("No permission request.");

    request.respond(true);
    await Effect.runPromise(browser.revokeSitePermissions(ORIGIN, "camera"));

    expect(fake.sent("Browser.setPermission").map((c) => c.params?.setting)).toEqual([
      "granted",
      "prompt",
    ]);
  });

  test("reports page notifications only for origins that the engine granted", async () => {
    const { fake, events } = await startWithTab();
    const notify = () =>
      callBinding(fake, { type: "notification", title: "Done", body: "Build passed" });

    notify();
    expect(events).toEqual([]);

    callBinding(fake, { type: "permission", requestId: 1, permission: "notifications" });
    const request = events[0];
    if (request?.type !== "permission_requested") throw new Error("No permission request.");
    request.respond(true);
    await settle();
    notify();

    expect(events.at(-1)).toEqual({
      type: "page_notification",
      tabId: TAB_ID,
      origin: ORIGIN,
      title: "Done",
      body: "Build passed",
    });
  });

  test("ignores binding payloads that do not match the page script", async () => {
    const { fake, events } = await startWithTab();

    fake.emit(
      "Runtime.bindingCalled",
      { name: CHROME_PAGE_BINDING, payload: "{not json", executionContextId: 7 },
      "S1",
    );
    callBinding(fake, { type: "permission", requestId: 1, permission: "usb" });

    expect(events).toEqual([]);
  });

  test("stop ends Chrome and detaches the live tabs", async () => {
    const { fake, events, browser, unexpectedExits } = await startWithTab();

    await Effect.runPromise(browser.stop());

    expect(fake.isStopped()).toBe(true);
    expect(events).toEqual([{ type: "tab_detached", tabId: TAB_ID }]);
    expect(unexpectedExits()).toBe(0);
  });
});
