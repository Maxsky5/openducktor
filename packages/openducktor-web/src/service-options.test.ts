import { browserPackageNames, missingBrowserPackages } from "./browser-setup";
import { expect, test } from "bun:test";
import { randomUUID, randomBytes } from "node:crypto";
import { parseServiceOptions } from "./service-options";

test("the server starts locally and accepts a full proxy endpoint", () => {
  expect(parseServiceOptions(["server"])).toMatchObject({
    mode: "server",
    listen: { listenHost: "127.0.0.1", listenPort: 14328 },
  });
  expect(
    parseServiceOptions([
      "server",
      "--host",
      "0.0.0.0",
      "--port",
      "9610",
      "--remote-endpoint",
      "https://host.test/odt",
      "--config-dir",
      "/config",
    ]),
  ).toMatchObject({
    mode: "server",
    listen: { listenHost: "0.0.0.0", listenPort: 9610, publicEndpoint: "https://host.test/odt" },
    configDir: "/config",
  });
  expect(() => parseServiceOptions(["server", "--port", "65536"])).toThrow();
  expect(() => parseServiceOptions(["server", "--host", "0.0.0.0"])).toThrow();
});
test("local commands distinguish runner IDs, token references and instances", () => {
  const runner = randomUUID();
  const instance = randomUUID();
  expect(
    parseServiceOptions(["server", "token", "create", "--runner", runner, "--instance", instance]),
  ).toMatchObject({
    mode: "owner",
    command: { type: "token-create", targetRunnerId: runner },
    instance,
  });
  const id = randomUUID();
  expect(parseServiceOptions(["server", "token", "revoke", id])).toMatchObject({
    mode: "owner",
    command: { type: "token-revoke", tokenId: id },
  });
  expect(() =>
    parseServiceOptions(["server", "token", "revoke", randomBytes(32).toString("base64url")]),
  ).toThrow("UUID");
});
test("standalone profiles separate registration and reconnect and never echo a token in parse errors", () => {
  const token = randomBytes(32).toString("base64url");
  expect(parseServiceOptions(["runner"])).toMatchObject({
    mode: "runner",
    profile: "default",
    allowHttp: false,
  });
  expect(parseServiceOptions(["runner", "--server", "https://host.test"])).toMatchObject({
    mode: "runner",
    server: "https://host.test",
    token: undefined,
  });
  expect(
    parseServiceOptions([
      "runner",
      "--profile",
      "test-3",
      "--server",
      "https://host.test",
      "--token",
      token,
    ]),
  ).toMatchObject({ profile: "test-3", token });
  expect(() => parseServiceOptions(["runner", "--profile", "../server"])).toThrow("profile");
  expect(() =>
    parseServiceOptions(["runner", "--profile", "test", "--config-dir", "root"]),
  ).toThrow("profile");
  expect(() => parseServiceOptions(["runner", "--token", token])).toThrow("--server");
  expect(() => parseServiceOptions(["runner", "--token", token])).not.toThrow(token);
});

test("browser setup uses the runner folder options and always checks the sandbox", () => {
  expect(parseServiceOptions(["browser", "setup", "--profile", "team"])).toMatchObject({
    mode: "browser",
    profile: "team",
  });
  expect(() =>
    parseServiceOptions(["browser", "setup", "--profile", "team", "--config-dir", "/config"]),
  ).toThrow();
  expect(() => parseServiceOptions(["browser", "setup", "--no-browser-sandbox"])).toThrow();
  expect(parseServiceOptions(["runner", "--no-browser-sandbox"])).toMatchObject({
    noSandbox: true,
  });
  expect(parseServiceOptions(["runner"])).not.toHaveProperty("noSandbox");
});

test("browser setup accepts installed libraries under either Debian name", () => {
  const installed = new Set(["libglib2.0-0t64", "libgbm1"]);
  const missing = missingBrowserPackages(installed, true);
  expect(missing).toContain("unzip");
  expect(missingBrowserPackages(installed, false)).not.toContain("unzip");
  expect(missing).toContain("libcups2");
  expect(missing).not.toContain("libglib2.0-0");
  expect(missing).not.toContain("libgbm1");
});

test("browser setup needs an index and prefers real t64 packages over virtual names", () => {
  const missing = ["libasound2", "libnspr4"];
  expect(browserPackageNames(missing, new Set())).toBeNull();
  expect(browserPackageNames(missing, new Set(missing))).toEqual(missing);
  expect(browserPackageNames(missing, new Set([...missing, "libasound2t64"]))).toEqual([
    "libasound2t64",
    "libnspr4",
  ]);
});
