import { beforeEach, describe, expect, test } from "bun:test";
import {
  configureBrowserRuntimeConfig,
  getBrowserAuthToken,
  getBrowserBackendUrl,
} from "./browser-config";
import originValidationCases from "./browser-origin-validation-cases.json";
import { portOfHttpOrigin } from "@openducktor/remote-host/http-origin";

describe("browser web host config", () => {
  beforeEach(() => {
    configureBrowserRuntimeConfig({});
  });

  test("falls back to the protocol default port", () => {
    expect(portOfHttpOrigin(new URL("http://127.0.0.1:14327"))).toBe("14327");
    expect(portOfHttpOrigin(new URL("http://127.0.0.1"))).toBe("80");
    expect(portOfHttpOrigin(new URL("https://machine.ts.net"))).toBe("443");
  });

  test("requires the launcher-injected backend URL", () => {
    configureBrowserRuntimeConfig({ appToken: "token" });
    const readBackendUrl = () => getBrowserBackendUrl();
    expect(readBackendUrl).toThrow("OpenDucktor web is missing the local web host URL");
    expect(readBackendUrl).toThrow(expect.objectContaining({ _tag: "WebValidationError" }));
  });

  test("requires the launcher-injected auth token", () => {
    configureBrowserRuntimeConfig({ backendUrl: "http://127.0.0.1:14327" });
    const readAuthToken = () => getBrowserAuthToken();
    expect(readAuthToken).toThrow("OpenDucktor web is missing the local web host app token");
    expect(readAuthToken).toThrow(expect.objectContaining({ _tag: "WebValidationError" }));
  });

  test("matches the shared loopback origin validation cases", () => {
    for (const testCase of originValidationCases) {
      configureBrowserRuntimeConfig({ backendUrl: testCase.input });
      const validate = () => getBrowserBackendUrl();

      if (testCase.expected) {
        expect(validate(), testCase.name).toBe(testCase.expected);
      } else {
        expect(validate, testCase.name).toThrow(testCase.errorIncludes);
        expect(validate, testCase.name).toThrow(
          expect.objectContaining({ _tag: "WebValidationError" }),
        );
      }
    }
  });

  test("uses the browser loopback hostname for backend requests", () => {
    configureBrowserRuntimeConfig({ backendUrl: "http://127.0.0.1:14327" });

    expect(getBrowserBackendUrl("http://localhost:1420")).toBe("http://localhost:14327");
    expect(getBrowserBackendUrl("http://[::1]:1420")).toBe("http://[::1]:14327");
  });

  test("keeps the injected backend hostname when the page origin is not loopback", () => {
    configureBrowserRuntimeConfig({ backendUrl: "http://127.0.0.1:14327" });

    expect(getBrowserBackendUrl("https://example.com")).toBe("http://127.0.0.1:14327");
  });

  test.each(["runner.localhost", "nested.runner.localhost.", "127.0.0.2", "[::ffff:7f00:1]"])(
    "preserves configured %s but rejects an unconfigured substitution",
    (hostname) => {
      configureBrowserRuntimeConfig({ backendUrl: "http://127.0.0.1:14327/api" });
      const substitute = () => getBrowserBackendUrl(`http://${hostname}:1420`);
      expect(substitute).toThrow("Open the launcher URL or configure --external-url");
      expect(substitute).toThrow(expect.objectContaining({ _tag: "WebValidationError" }));
      configureBrowserRuntimeConfig({ backendUrl: `http://${hostname}:14327/api` });
      expect(getBrowserBackendUrl("http://localhost:1420")).toBe("http://localhost:14327/api");
      expect(getBrowserBackendUrl(`http://${hostname}:1420`)).toBe(`http://${hostname}:14327/api`);
    },
  );

  test("keeps the injected backend hostname for opaque browser origins", () => {
    configureBrowserRuntimeConfig({ backendUrl: "http://127.0.0.1:14327" });

    expect(getBrowserBackendUrl("null")).toBe("http://127.0.0.1:14327");
  });

  test("uses a remote backend URL injected by the launcher runtime config", () => {
    configureBrowserRuntimeConfig({
      backendUrl: "http://100.64.0.1:14327",
      appToken: "token",
    });
    expect(getBrowserBackendUrl()).toBe("http://100.64.0.1:14327");
    expect(getBrowserAuthToken()).toBe("token");
  });

  test("keeps the backend path when aligning a loopback browser origin", () => {
    configureBrowserRuntimeConfig({
      backendUrl: "http://127.0.0.1:14327/api",
      appToken: "token",
    });
    expect(getBrowserBackendUrl("http://localhost:1420")).toBe("http://localhost:14327/api");
  });
});
