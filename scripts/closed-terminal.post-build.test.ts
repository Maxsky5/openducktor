import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/openducktor-web/dist/cli.js", import.meta.url));
// A runner saves a credential. Linux can use a key file, but macOS always uses the OS keychain.
const canSaveCredential =
  process.platform === "linux" || process.env.ODT_OS_SECURE_STORE_TESTS === "1";
// Each case starts and stops real host processes, which can take longer than the default limit.
const PROCESS_TIMEOUT_MS = 30_000;

/** A runtime that ignores its closed input, so only a clean stop of its host ends it. */
const runtimeScript = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "opencode v2.6.6"; exit 0; fi
echo $$ > "$ODT_TEST_RUNTIME_PID"
exec sleep 600
`;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const createHome = async () => {
  const home = await mkdtemp(path.join(tmpdir(), "odt-closed-terminal-"));
  cleanups.push(() => rm(home, { force: true, recursive: true }));
  const runtime = path.join(home, "opencode");
  const noRuntime = path.join(home, "no-runtime");
  await writeFile(runtime, runtimeScript, { mode: 0o700 });
  await writeFile(noRuntime, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const pidFile = path.join(home, "runtime.pid");
  const env = {
    ...process.env,
    // The macOS keychain belongs to the home of the user.
    HOME: process.platform === "darwin" && canSaveCredential ? process.env.HOME : home,
    OPENDUCKTOR_CONFIG_DIR: path.join(home, "base"),
    OPENDUCKTOR_OPENCODE_BINARY: runtime,
    OPENDUCKTOR_CLAUDE_BINARY: noRuntime,
    OPENDUCKTOR_CODEX_BINARY: noRuntime,
    ODT_TEST_RUNTIME_PID: pidFile,
  };
  const start = (...args: string[]) => {
    const decoder = new TextDecoder();
    let output = "";
    const child = Bun.spawn({
      cmd: ["node", cli, ...args],
      env,
      terminal: { data: (_terminal, chunk) => (output += decoder.decode(chunk, { stream: true })) },
    });
    cleanups.push(async () => {
      child.kill("SIGKILL");
      await child.exited;
    });
    const printed = async (pattern: RegExp) => {
      for (;;) {
        const match = pattern.exec(output);
        if (match) return match[1];
        if (child.exitCode !== null) throw new Error(`The command stopped early.\n${output}`);
        await Bun.sleep(10);
      }
    };
    const closeTerminal = () => {
      child.terminal!.close();
      return child.exited;
    };
    return { printed, closeTerminal };
  };
  const runtimePid = async () => {
    let saved = "";
    while (!saved) {
      await Bun.sleep(10);
      if (await Bun.file(pidFile).exists()) saved = await Bun.file(pidFile).text();
    }
    const pid = Number(saved);
    cleanups.push(async () => {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    });
    return pid;
  };
  return { home, env, start, runtimePid };
};

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe.skipIf(process.platform === "win32")("a closed terminal", () => {
  test(
    "stops the web launcher and its runtimes",
    async () => {
      const { start, runtimePid } = await createHome();
      const launcher = start("--port", "0", "--backend-port", "0");
      await launcher.printed(/(web is ready)/);
      const runtime = await runtimePid();
      expect(await launcher.closeTerminal()).toBe(129);
      expect(isRunning(runtime)).toBe(false);
    },
    PROCESS_TIMEOUT_MS,
  );

  test(
    "stops a server",
    async () => {
      const { home, start } = await createHome();
      const server = start("server", "--port", "0", "--config-dir", path.join(home, "server"));
      await server.printed(/Instance (\S+)/);
      expect(await server.closeTerminal()).toBe(0);
    },
    PROCESS_TIMEOUT_MS,
  );

  test.skipIf(!canSaveCredential)(
    "stops a runner and its runtimes",
    async () => {
      const { home, env, start, runtimePid } = await createHome();
      const serverRoot = path.join(home, "server");
      const server = start("server", "--port", "0", "--config-dir", serverRoot);
      const address = await server.printed(/Public endpoint (\S+)/);
      await server.printed(/Instance (\S+)/);
      const issued = await Bun.$`node ${cli} server token create --config-dir ${serverRoot}`
        .env(env)
        .text();
      const token = /Registration token (\S+)/.exec(issued)![1]!;
      const keyFile = path.join(home, "keys", "key");
      await mkdir(path.dirname(keyFile), { mode: 0o700 });
      await writeFile(keyFile, randomBytes(32), { mode: 0o600 });

      const args = ["--config-dir", path.join(home, "runner"), "--server", address!];
      if (process.platform === "linux") args.push("--secret-key-file", keyFile);
      const runner = start("runner", ...args, "--token", token);
      await runner.printed(/Runner (\S+) connected/);
      if (process.platform === "darwin") {
        const credentials = path.join(home, "runner", "credentials", "runner");
        const [record] = [...new Bun.Glob("*/*.cache").scanSync(credentials)];
        const account = record!.replace(/\.cache$/u, "");
        cleanups.push(async () => {
          await Bun.$`security delete-generic-password -s "OpenDucktor Runner" -a ${account}`.quiet();
        });
      }
      const runtime = await runtimePid();
      expect(await runner.closeTerminal()).toBe(0);
      expect(isRunning(runtime)).toBe(false);
    },
    PROCESS_TIMEOUT_MS,
  );
});
