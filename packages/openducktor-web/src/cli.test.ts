import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { createLauncherOptions, parseCliArgs, parseCliArgsEffect } from "./cli";

test("reports malformed workspace arguments before opening the production config directory", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "odt-web-cli-"));
  const configDir = path.join(home, ".openducktor");
  try {
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        fileURLToPath(new URL("./cli.ts", import.meta.url)),
        "--workspace",
        "--allow-production-config",
        "--host",
      ],
      env: { ...process.env, HOME: home, USERPROFILE: home, OPENDUCKTOR_CONFIG_DIR: configDir },
      stdout: "ignore",
      stderr: "pipe",
      timeout: 4000,
    });
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(exitCode).toBe(1);
    expect(stderr.trim()).toBe("Missing value for --host.");
    expect(existsSync(configDir)).toBe(false);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
  // Loading the CLI in a child process can take longer than the package test timeout.
}, 5000);

const expectRejected = (args: string[], message: string | RegExp): void => {
  const parse = () => parseCliArgs(args);
  expect(parse).toThrow(message);
  expect(parse).toThrow(expect.objectContaining({ _tag: "WebValidationError" }));
};

describe("web CLI argument parsing", () => {
  test("uses OS-assigned ports for workspace development", () => {
    expect(parseCliArgs(["--workspace"])).toMatchObject({
      frontendPort: 0,
      backendPort: 0,
      workspaceMode: true,
    });
  });

  test("reads the production config acknowledgement as a workspace CLI flag", () => {
    expect(parseCliArgs(["--workspace", "--allow-production-config"])).toMatchObject({
      workspaceMode: true,
      allowProductionConfig: true,
    });
    expect(() => parseCliArgs(["--workspace", "--host", "--allow-production-config"])).toThrow(
      "Missing value for --host.",
    );
  });

  test("keeps fixed defaults for installed static launches", () => {
    expect(parseCliArgs([])).toMatchObject({
      frontendPort: 1420,
      backendPort: 14327,
      workspaceMode: false,
    });
  });

  test("parses explicit frontend and backend ports", () => {
    expect(parseCliArgs(["--port", "1421", "--backend-port", "14328"])).toMatchObject({
      frontendPort: 1421,
      backendPort: 14328,
      remotePort: 14328,
    });
  });

  test("parses a bind host and external URL for network deployments", () => {
    expect(
      parseCliArgs([
        "--host",
        "100.64.0.1",
        "--external-url",
        "http://100.64.0.1:1420",
        "--backend-port",
        "14328",
      ]),
    ).toMatchObject({
      host: "100.64.0.1",
      externalUrl: "http://100.64.0.1:1420",
      backendPort: 14328,
      remotePort: 14328,
    });
  });

  test("normalizes the external URL to its origin", () => {
    expect(
      parseCliArgs(["--host", "0.0.0.0", "--external-url", " http://100.64.0.1:1420/ "]),
    ).toMatchObject({
      host: "0.0.0.0",
      externalUrl: "http://100.64.0.1:1420",
    });
  });

  test.each([
    "http://100.64.0.1:1420",
    "0.0.0.0:1420",
    "localhost:80",
    "localhost/path",
    "[invalid]",
    "[::1]:1420",
    "0:0:0:0:0:0:0:1",
    "a[b",
    "a]b",
  ])("rejects invalid bind host %s", (host) => {
    expectRejected(["--host", host], "Invalid --host value");
  });

  test("rejects invalid external URLs", () => {
    expectRejected(["--external-url", "ftp://100.64.0.1:1420"], "must use http or https");
    expectRejected(["--external-url", "not a url"], "OpenDucktor web --external-url is invalid.");
    expect(() => parseCliArgs(["--external-url", "not a url"])).not.toThrow(
      "Start the app through",
    );
  });

  test("accepts a bracketed IPv6 bind host and external URLs with a default port", () => {
    expect(parseCliArgs(["--host", "[0:0:0:0:0:0:0:1]"])).toMatchObject({
      host: "[::1]",
    });
    expect(
      parseCliArgs(["--host", "0.0.0.0", "--external-url", "https://machine.ts.net:443"]),
    ).toMatchObject({
      host: "0.0.0.0",
      externalUrl: "https://machine.ts.net",
    });
    expect(parseCliArgs(["--external-url", "http://100.64.0.1"])).toMatchObject({
      externalUrl: "http://100.64.0.1",
    });
  });

  test("parses and normalizes a base path", () => {
    expect(parseCliArgs(["--base-path", "/api/"])).toMatchObject({
      basePath: "/api",
    });
    expect(parseCliArgs(["--base-path", "/deep/nested/api"])).toMatchObject({
      basePath: "/deep/nested/api",
    });
    expect(parseCliArgs(["--base-path", "/api/v1"])).toMatchObject({ basePath: "/api/v1" });
  });

  test.each(["api", "/api?x=1", "/api#x", "/api//nested", "/", "/%61pi", "/api/.", "/foo/../api"])(
    "rejects invalid base path %s",
    (basePath) => {
      expectRejected(["--base-path", basePath], `Invalid --base-path value: ${basePath}`);
    },
  );

  test.each(["/shutdown", "/channel/nested", "/local-attachment-preview", "/browser"])(
    "rejects backend namespace base path %s",
    (basePath) => {
      expect(() => parseCliArgs(["--base-path", basePath])).toThrow(
        "Use /api or another nonconflicting path",
      );
    },
  );

  test("rejects malformed port values instead of truncating trailing text", () => {
    expectRejected(["--backend-port", "14327abc"], "Invalid --backend-port value: 14327abc");
    expectRejected(["--port", "14.20"], "Invalid --port value: 14.20");
  });

  test("accepts OS-assigned ports and rejects ports outside the TCP range", () => {
    expect(parseCliArgs(["--port", "0", "--backend-port", "0"])).toMatchObject({
      frontendPort: 0,
      backendPort: 0,
    });
    expectRejected(["--backend-port", "65536"], "Invalid --backend-port value: 65536");
  });

  test("creates a fresh valid identity for each workspace launch", () => {
    const packageRoot = path.resolve("packages/openducktor-web");
    const first = createLauncherOptions(
      { workspaceMode: true, frontendPort: 0, backendPort: 0 },
      packageRoot,
    );
    const second = createLauncherOptions(
      { workspaceMode: true, frontendPort: 0, backendPort: 0 },
      packageRoot,
    );

    expect(first.developmentInstanceId).toMatch(/^browser-[a-f0-9]{12}$/u);
    expect(second.developmentInstanceId).toMatch(/^browser-[a-f0-9]{12}$/u);
    expect(second.developmentInstanceId).not.toBe(first.developmentInstanceId);
  });

  test("builds isolated workspace launcher options without reading process environment", () => {
    const packageRoot = path.resolve("packages/openducktor-web");
    const options = createLauncherOptions(
      { workspaceMode: true, frontendPort: 0, backendPort: 0 },
      packageRoot,
    );

    expect(options).toMatchObject({
      packageRoot,
      frontendPort: 0,
      backendPort: 0,
      workspaceMode: true,
      workspaceRoot: path.resolve(packageRoot, "../.."),
    });
  });

  test.each([
    [["--port"], "Missing value for --port."],
    [["--port", "--backend-port", "14328"], "Missing value for --port."],
    [["--backend-port", "--workspace"], "Missing value for --backend-port."],
    [["--host"], "Missing value for --host."],
    [["--external-url"], "Missing value for --external-url."],
    [["--base-path"], "Missing value for --base-path."],
    [["--remote-endpoint"], "--remote-endpoint requires a complete work endpoint."],
    [["--unexpected"], "Unknown option: --unexpected"],
  ])("rejects missing option values and unknown options: %j", (args, message) => {
    expectRejected(args, message);
  });

  test.each([
    ["--host", "Invalid --host value: ."],
    ["--external-url", /must use http or https|is invalid/],
    ["--base-path", "Invalid --base-path value: ."],
    ["--port", "Invalid --port value: ."],
  ])("rejects an empty %s value as invalid, not missing", (option, message) => {
    expectRejected([option, ""], message);
  });

  test("rejects external URL port 0 before launch", () => {
    expectRejected(["--external-url", "http://example.com:0"], "must not use port 0");
  });

  test("returns help before launcher setup", async () => {
    await expect(Effect.runPromise(parseCliArgsEffect(["--help"]))).resolves.toEqual({
      _tag: "Help",
    });
  });
});
