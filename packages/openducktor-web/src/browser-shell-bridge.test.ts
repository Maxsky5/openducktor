import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import packageJson from "../package.json";
import { createBrowserShellBridge } from "./browser-shell-bridge";

describe("browser shell bridge", () => {
  let previousAppVersion: string | undefined;

  beforeEach(() => {
    previousAppVersion = process.env.VITE_ODT_APP_VERSION;
    process.env.VITE_ODT_APP_VERSION = packageJson.version;
  });

  afterEach(() => {
    if (previousAppVersion === undefined) {
      delete process.env.VITE_ODT_APP_VERSION;
      return;
    }

    process.env.VITE_ODT_APP_VERSION = previousAppVersion;
  });

  test("reports the web runner version and external update policy", async () => {
    const bridge = createBrowserShellBridge();

    expect(bridge.editorClipboard).toBeUndefined();
    expect(await bridge.appUpdates.getState()).toEqual({
      status: "disabled",
      currentVersion: packageJson.version,
      disabledCode: "unsupported_web_runner",
      disabledReason: "The browser runner does not install updates in OpenDucktor.",
    });
  });

  test("fails when the web build version is missing", () => {
    delete process.env.VITE_ODT_APP_VERSION;

    expect(() => createBrowserShellBridge()).toThrow("OpenDucktor web build version is missing.");
  });

  describe("external URLs", () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    // A browser returns null for a page that opens with noopener.
    const open = mock((..._args: string[]) => null);

    beforeEach(() => {
      open.mockClear();
      Object.defineProperty(globalThis, "window", { configurable: true, value: { open } });
    });

    afterEach(() => {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    });

    test("opens absolute http and https URLs in a separate tab", async () => {
      const bridge = createBrowserShellBridge();

      await bridge.openExternalUrl("https://example.com/path?q=1");
      await bridge.openExternalUrl(" http://localhost:1420/kanban ");

      expect(open.mock.calls).toEqual([
        ["https://example.com/path?q=1", "_blank", "noopener,noreferrer"],
        ["http://localhost:1420/kanban", "_blank", "noopener,noreferrer"],
      ]);
    });

    test.each([
      ["javascript:alert(1)", "Use an http or https external URL."],
      ["file:///tmp/secret.txt", "Use an http or https external URL."],
      ["/relative/path", "Use an absolute http or https external URL."],
      ["not a url", "Use an absolute http or https external URL."],
    ])("rejects %s", async (url, message) => {
      const bridge = createBrowserShellBridge();

      await expect(bridge.openExternalUrl(url)).rejects.toThrow(message);
      expect(open).not.toHaveBeenCalled();
    });
  });
});
