import { test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Both shells use Node Request and WebSocket semantics, which differ from Bun.
test.each([
  ["remote routes and host channels work on Node", "remote-work-interface.node-fixture.ts"],
  [
    "terminal frames keep their order and content when Node compresses them",
    "terminals/terminal-websocket-handler.node-fixture.ts",
  ],
])(
  "%s",
  async (_name, fixture) => {
    // Like the shells, the bundle loads playwright-core from the dependencies of the host.
    const cache = fileURLToPath(new URL("../../host/node_modules/.cache", import.meta.url));
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "openducktor-remote-node-"));
    try {
      const result = await Bun.build({
        entrypoints: [fileURLToPath(new URL(`./${fixture}`, import.meta.url))],
        target: "node",
        external: ["playwright-core"],
        outdir: directory,
        naming: "remote-check.mjs",
      });
      if (!result.success) throw new Error(result.logs.map(String).join("\n"));
      const output = result.outputs[0];
      if (!output) throw new Error("The Node remote test bundle is missing.");
      await promisify(execFile)("node", ["--expose-gc", output.path], { timeout: 10_000 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  15_000,
);
