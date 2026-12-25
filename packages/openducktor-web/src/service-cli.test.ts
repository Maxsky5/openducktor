import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** Runs `openducktor <args>` with its own home, so no command can reach the config of the user. */
const createCli = async () => {
  const home = await mkdtemp(path.join(tmpdir(), "odt-service-cli-"));
  cleanups.push(() => rm(home, { force: true, recursive: true }));
  const base = path.join(home, "base");
  const start = (...args: string[]) => {
    const child = Bun.spawn({
      cmd: [process.execPath, fileURLToPath(new URL("./cli.ts", import.meta.url)), ...args],
      env: { ...process.env, HOME: home, USERPROFILE: home, OPENDUCKTOR_CONFIG_DIR: base },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    cleanups.push(async () => {
      child.kill();
      await child.exited;
    });
    return child;
  };
  const run = async (...args: string[]) => {
    const child = start(...args);
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  };
  return { home, base, start, run };
};

/** The output of a server up to its instance ID, which it prints last. */
const readReady = async (stdout: ReadableStream<Uint8Array>) => {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stdout) {
    text += decoder.decode(chunk, { stream: true });
    if (/^Instance .+$/m.test(text)) break;
  }
  return text;
};

// Each command loads the host in a new process, which can take longer than the package test timeout.
const PROCESS_TIMEOUT_MS = 15_000;

test(
  "a server in its own directory issues a runner token and stops when its terminal closes",
  async () => {
    const cli = await createCli();
    const root = path.join(cli.home, "server");
    const server = cli.start("server", "--port", "0", "--config-dir", root);
    const ready = await readReady(server.stdout);
    const endpoint = /^Public endpoint (.+)$/m.exec(ready)?.[1];
    expect(endpoint).toStartWith("http://127.0.0.1:");

    const [issued, second] = await Promise.all([
      cli.run("server", "token", "create", "--config-dir", root),
      cli.run(
        "server",
        "--port",
        new URL(endpoint!).port,
        "--config-dir",
        path.join(cli.home, "b"),
      ),
    ]);
    expect(issued.stderr).toBe("");
    expect(issued.stdout).toContain(`Server ${endpoint}\n`);
    expect(issued.stdout).toMatch(/^Registration token \S{43}$/m);

    expect(second.exitCode).toBe(1);
    expect(second.stderr).toContain("Choose another port with --port");

    expect(existsSync(path.join(root, "database.sqlite"))).toBe(true);
    expect(existsSync(path.join(root, "runtime", "mcp-bridge.json"))).toBe(false);
    expect(existsSync(cli.base)).toBe(false);

    // Windows ends a process for each signal, so a clean stop shows only on macOS and Linux.
    if (process.platform === "win32") return;
    // The shell and the system can each send SIGHUP, so a later one must not end the clean stop.
    while (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGHUP");
      await Bun.sleep(5);
    }
    expect(server.exitCode).toBe(0);
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "a runner keeps each profile in its own directory",
  async () => {
    const cli = await createCli();
    const custom = path.join(cli.home, "custom");
    const [profile, directory] = await Promise.all([
      cli.run("runner", "--profile", "lab"),
      cli.run("runner", "--config-dir", custom),
    ]);
    for (const { exitCode, stderr } of [profile, directory]) {
      expect(exitCode).toBe(1);
      expect(stderr).toContain("select Connect runner");
    }
    expect(existsSync(path.join(cli.base, "runners", "lab", "runner.sqlite"))).toBe(true);
    expect(existsSync(path.join(cli.base, "runner.sqlite"))).toBe(false);
    expect(existsSync(path.join(custom, "runner.sqlite"))).toBe(true);
  },
  PROCESS_TIMEOUT_MS,
);
