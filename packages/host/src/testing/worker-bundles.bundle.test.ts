import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runWorkerBundle,
  type WorkerBundleRuntime,
  workerBundleRuntimes,
} from "../test-support/worker-bundle-runtimes";

// Electron and the web runner ship these workers as Node bundles. This test builds each worker
// with its fixture and runs the same protocol checks under Node, Bun, and Electron.
const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
let runtimes: WorkerBundleRuntime[];
let outputDirectory = "";

beforeAll(
  async () => {
    outputDirectory = await mkdtemp(path.join(tmpdir(), "odt-worker-bundles-"));
    runtimes = workerBundleRuntimes();
    const result = await Bun.build({
      entrypoints: [
        path.join(sourceDirectory, "../adapters/attachments/generated-image-worker.ts"),
        path.join(sourceDirectory, "../adapters/claude/claude-transcript-worker.ts"),
        path.join(sourceDirectory, "generated-image-worker-bundle.fixture.ts"),
        path.join(sourceDirectory, "claude-transcript-worker-bundle.fixture.ts"),
        path.join(sourceDirectory, "../adapters/usage/usage-index-worker.ts"),
        path.join(sourceDirectory, "../adapters/usage/usage-parser-worker.ts"),
        path.join(sourceDirectory, "usage-worker-bundle.fixture.ts"),
        path.join(sourceDirectory, "worktree-asar-copy.fixture.ts"),
      ],
      outdir: outputDirectory,
      target: "node",
      naming: "[name].[ext]",
    });
    if (!result.success) {
      throw new AggregateError(result.logs, "The worker bundle build failed.");
    }
    // The output has no package.json. Mark it as ESM so Node loads the .js bundles as modules.
    await writeFile(path.join(outputDirectory, "package.json"), '{"type":"module"}\n');
  },
  // Setup may download Electron before bundling the workers and their dependencies.
  120_000,
);

afterAll(async () => {
  await rm(outputDirectory, { recursive: true, force: true });
});

test.each([
  { name: "generated image", file: "generated-image" },
  { name: "Claude transcript", file: "claude-transcript" },
  // The usage fixture starts the index and parser workers next to it, and reads a zstd rollout.
  { name: "usage", file: "usage" },
])(
  "the bundled $name worker handles its protocol under Node, Bun, and Electron",
  async ({ file }) => {
    for (const runtime of runtimes) {
      const stdout = await runWorkerBundle(
        runtime,
        path.join(outputDirectory, `${file}-worker-bundle.fixture.js`),
        path.join(outputDirectory, `${file}-worker.js`),
      );
      expect(stdout).toContain(`Worker bundle passed: ${runtime.name} `);
    }
  },
  // The protocol check starts a child process for each runtime.
  120_000,
);

test("the worktree file adapter copies and removes .asar files under Node, Bun, and Electron", async () => {
  for (const runtime of runtimes) {
    const directory = path.join(outputDirectory, `asar-${runtime.name}`);
    await mkdir(path.join(directory, "repo", "deps"), { recursive: true });
    await mkdir(path.join(directory, "worktree"));
    for (const file of ["app.asar", "deps/lib.asar"])
      await writeFile(path.join(directory, "repo", file), file);

    // The fixture copies both paths into the worktree, then it removes the repository.
    await runWorkerBundle(
      runtime,
      path.join(outputDirectory, "worktree-asar-copy.fixture.js"),
      directory,
    );

    for (const file of ["app.asar", "deps/lib.asar"])
      expect(await readFile(path.join(directory, "worktree", file), "utf8")).toBe(file);
    const repo = await stat(path.join(directory, "repo")).catch(({ code }) => code);
    expect(repo).toBe("ENOENT");
  }
  // The check starts a child process for each runtime.
}, 120_000);
