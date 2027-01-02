import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  closeLinkMenu,
  type InAppLinkTarget,
  linkMenuRequest,
  linkOpenChoiceForClick,
  openClickedLink,
  openLink,
  showLinkMenu,
  registerInAppLinkTarget,
  systemLink,
} from "./link-open";

const URL_TO_OPEN = "https://example.com/docs";
const ANCHOR = { x: 10, y: 20, width: 30, height: 12 };
const PLAIN = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const originalPlatform = Object.getOwnPropertyDescriptor(globalThis.navigator, "platform");

const usePlatform = (platform: string): void => {
  Object.defineProperty(globalThis.navigator, "platform", { configurable: true, value: platform });
};

const target = (blockedReason: string | null = null) => {
  const opened: string[] = [];
  const value: InAppLinkTarget = {
    blockedReason,
    open: async (url) => {
      opened.push(url);
    },
  };
  return { value, opened };
};

let systemOpened: string[] = [];
const openExternalUrl = async (url: string) => {
  systemOpened.push(url);
};
const cleanups: Array<() => void> = [];

beforeEach(() => {
  usePlatform("MacIntel");
  systemOpened = [];
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  closeLinkMenu();
  // The test platform is an own property over the getter of the navigator prototype.
  if (originalPlatform) Object.defineProperty(globalThis.navigator, "platform", originalPlatform);
  else Reflect.deleteProperty(globalThis.navigator, "platform");
});

describe("link open", () => {
  test("a system link never opens a loopback address without an available runner", async () => {
    const url = "http://localhost:3000/";
    await expect(systemLink(url).open(openExternalUrl)).rejects.toThrow("runner");
    const offline = systemLink(url, {
      runnerId: "vps",
      workspaceId: "repo",
      systemReason: "Runner offline",
      forward: true,
      openSystem: openExternalUrl,
    });
    expect(offline.blockedReason).toBe("Runner offline");
    await expect(offline.open(openExternalUrl)).rejects.toThrow("Runner offline");
    expect(systemOpened).toEqual([]);
  });

  test("a detected LAN port keeps its runner even when loopback forwarding cannot reach it", async () => {
    const url = "http://192.168.1.40:3000/";
    const source = {
      processPort: true as const,
      runnerId: "A",
      workspaceId: "repo",
      systemReason: null,
      forward: true,
      openSystem: openExternalUrl,
    };
    const panel = target();
    cleanups.push(
      registerInAppLinkTarget({ ...panel.value, source: { ...source, runnerId: "B" } }),
    );
    showLinkMenu(url, ANCHOR, source);
    const port = linkMenuRequest()?.source;
    expect(port).toBe(source);
    await expect(openLink(url, "app", openExternalUrl, port)).rejects.toThrow("same workspace");
    await expect(openLink(url, "system", openExternalUrl, port)).rejects.toThrow("loopback");
    expect(systemOpened).toEqual([]);
    expect(panel.opened).toEqual([]);
    cleanups.push(registerInAppLinkTarget({ ...panel.value, source }));
    await openLink(url, "app", openExternalUrl, port);
    expect(panel.opened).toEqual([url]);
    await openLink(url, "system", openExternalUrl);
    expect(systemOpened).toEqual([url]);
  });

  test("a loopback shortcut uses the content runner even without a panel or with another panel selected", async () => {
    const url = "http://localhost:3000/";
    const source = {
      runnerId: "vps",
      workspaceId: "repo",
      systemReason: null,
      forward: true,
      openSystem: async () => openExternalUrl("http://forward.localhost/"),
    };
    const click = { ...PLAIN, metaKey: true };
    await openClickedLink(url, click, ANCHOR, openExternalUrl, source);
    const panel = target();
    cleanups.push(
      registerInAppLinkTarget({ ...panel.value, source: { ...source, runnerId: "local" } }),
    );
    await openClickedLink(url, { ...click, shiftKey: true }, ANCHOR, openExternalUrl, source);
    expect(linkMenuRequest()?.source).toBe(source);
    expect(panel.opened).toEqual([]);
    await expect(openClickedLink(url, click, ANCHOR, openExternalUrl)).rejects.toThrow("runner");
    expect(systemOpened).toEqual(["http://forward.localhost/"]);
  });

  test("Cmd+Click opens the system browser and Shift+Cmd+Click a browser tab on macOS", () => {
    expect(linkOpenChoiceForClick({ ...PLAIN, metaKey: true })).toBe("system");
    expect(linkOpenChoiceForClick({ ...PLAIN, metaKey: true, shiftKey: true })).toBe("app");
    expect(linkOpenChoiceForClick({ ...PLAIN, ctrlKey: true })).toBeNull();
    expect(linkOpenChoiceForClick(PLAIN)).toBeNull();
  });

  test("Ctrl is the modifier on Windows and Linux", () => {
    usePlatform("Win32");

    expect(linkOpenChoiceForClick({ ...PLAIN, ctrlKey: true })).toBe("system");
    expect(linkOpenChoiceForClick({ ...PLAIN, metaKey: true })).toBeNull();
  });

  test("a plain click shows the menu when the page has browser tabs", async () => {
    const { value } = target();
    cleanups.push(registerInAppLinkTarget(value));

    await openClickedLink(URL_TO_OPEN, PLAIN, ANCHOR, openExternalUrl);

    expect(linkMenuRequest()).toEqual({ url: URL_TO_OPEN, anchor: ANCHOR });
    expect(systemOpened).toEqual([]);
  });

  test("a plain click opens the system browser on a page without browser tabs or for mail links", async () => {
    await expect(
      openClickedLink("http://localhost:3000", PLAIN, ANCHOR, openExternalUrl),
    ).rejects.toThrow("runner");
    await openClickedLink("https://example.org", PLAIN, ANCHOR, openExternalUrl);
    const { value } = target();
    cleanups.push(registerInAppLinkTarget(value));
    await openClickedLink("mailto:team@example.com", PLAIN, ANCHOR, openExternalUrl);

    expect(systemOpened).toEqual(["https://example.org", "mailto:team@example.com"]);
    expect(linkMenuRequest()).toBeNull();
  });

  test("Shift+Cmd+Click opens a browser tab of the last page, or says why it cannot", async () => {
    const first = target();
    const second = target("Close a browser tab to open another one.");
    cleanups.push(registerInAppLinkTarget(first.value));
    const unregister = registerInAppLinkTarget(second.value);
    const shifted = { ...PLAIN, metaKey: true, shiftKey: true };

    await expect(openClickedLink(URL_TO_OPEN, shifted, ANCHOR, openExternalUrl)).rejects.toThrow(
      "Close a browser tab to open another one.",
    );
    unregister();
    await openClickedLink(URL_TO_OPEN, shifted, ANCHOR, openExternalUrl);

    expect(first.opened).toEqual([URL_TO_OPEN]);
    expect(second.opened).toEqual([]);
  });
});

test("a loopback link of another runner leaves the choice of its page to the browser tabs of the panel", async () => {
  const address = "http://localhost:3000/";
  const previewed: string[] = [];
  const source = {
    runnerId: "A",
    workspaceId: "repo",
    forward: true,
    systemReason: null,
    openSystem: openExternalUrl,
    preview: async (_tabId: string, url: string) => {
      previewed.push(url);
    },
  };
  const panel = target();
  const unregister = registerInAppLinkTarget({ ...panel.value, source });
  await expect(
    openLink(address, "app", openExternalUrl, { ...source, runnerId: "B" }),
  ).rejects.toThrow("same workspace");
  await openLink(address, "app", openExternalUrl, source);
  expect(panel.opened).toEqual([address]);

  unregister();
  const full = target("Tab limit reached");
  cleanups.push(registerInAppLinkTarget({ ...full.value, source }));
  await expect(openLink(address, "app", openExternalUrl, source)).rejects.toThrow(
    "Tab limit reached",
  );
  expect(full.opened).toEqual([]);
  expect(previewed).toEqual([]);
  expect(systemOpened).toEqual([]);
});
