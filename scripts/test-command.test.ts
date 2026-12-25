import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scripts } from "../package.json";

const suites = [
  "@openducktor/frontend",
  "@openducktor/host",
  "@openducktor/web",
  "@openducktor/small-suite",
];

test("runs every suite and reports failure when the root script tests fail", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "openducktor-test-command-"));
  try {
    const testScripts = Object.entries(scripts).filter(([name]) => /^test(:|$)/.test(name));
    await Bun.write(
      path.join(directory, "package.json"),
      JSON.stringify({
        private: true,
        workspaces: ["suites/*"],
        scripts: { ...Object.fromEntries(testScripts), "test:scripts": "exit 1" },
      }),
    );
    for (const [index, name] of suites.entries()) {
      const workspace = path.join(directory, "suites", String(index));
      await mkdir(workspace, { recursive: true });
      await Bun.write(
        path.join(workspace, "package.json"),
        JSON.stringify({ name, scripts: { test: `echo Ran ${name} with` } }),
      );
    }

    const result = Bun.spawnSync({
      cmd: [process.execPath, "run", "test"],
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2_000,
    });

    expect(result.exitCode, result.stderr.toString()).toBe(1);
    const output = result.stdout.toString();
    for (const shard of ["1/3", "2/3", "3/3"]) {
      expect(output).toContain(`Ran @openducktor/frontend with --shard=${shard}`);
    }
    for (const name of suites) expect(output).toContain(`Ran ${name} with`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
