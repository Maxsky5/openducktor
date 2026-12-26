import { Effect } from "effect";
import { EventEmitter } from "node:events";
import {
  type KillProcess,
  processTreeHasChildren,
  shouldStartDetachedProcessGroup,
  terminateProcessTree,
  waitForChildProcessClose,
} from "./process-tree";

const noopKill: KillProcess = () => true;
const noopProcessCommand = () =>
  Effect.succeed({
    status: 0,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  });
const processIsAlive = () => true;

describe("process-tree", () => {
  test("detects a Unix child process from the parent-process table", async () => {
    const hasChildren = await Effect.runPromise(
      processTreeHasChildren(1234, {
        platform: "darwin",
        runCommand: () =>
          Effect.succeed({
            status: 0,
            stderr: Buffer.alloc(0),
            stdout: Buffer.from("   1\n1234\n  77\n"),
          }),
      }),
    );

    expect(hasChildren).toBe(true);
  });

  test("reports an idle Unix process when no child uses its pid", async () => {
    const hasChildren = await Effect.runPromise(
      processTreeHasChildren(1234, {
        platform: "linux",
        runCommand: () =>
          Effect.succeed({
            status: 0,
            stderr: Buffer.alloc(0),
            stdout: Buffer.from("   1\n  42\n  77\n"),
          }),
      }),
    );

    expect(hasChildren).toBe(false);
  });

  test.skipIf(process.platform === "win32")(
    "inspects real Unix processes with the default command runner",
    async () => {
      const parent = Bun.spawn(["sh", "-c", "sleep 30 & printf 'ready\\n'; wait"], {
        detached: true,
        stdout: "pipe",
      });
      const idle = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
      const output = parent.stdout.getReader();
      try {
        const ready = await output.read();
        expect(new TextDecoder().decode(ready.value)).toBe("ready\n");
        const [parentHasChildren, idleHasChildren] = await Promise.all([
          Effect.runPromise(processTreeHasChildren(parent.pid)),
          Effect.runPromise(processTreeHasChildren(idle.pid)),
        ]);

        expect(parentHasChildren).toBe(true);
        expect(idleHasChildren).toBe(false);
      } finally {
        output.releaseLock();
        idle.kill("SIGKILL");
        if (parent.exitCode === null) process.kill(-parent.pid, "SIGKILL");
        await Promise.all([parent.exited, idle.exited]);
      }
    },
  );

  test("uses one direct Windows process query", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const hasChildren = await Effect.runPromise(
      processTreeHasChildren(1234, {
        platform: "win32",
        runCommand: (command, args) => {
          calls.push({ command, args });
          return Effect.succeed({
            status: 0,
            stderr: Buffer.alloc(0),
            stdout: Buffer.from("4321\r\n"),
          });
        },
      }),
    );

    expect(hasChildren).toBe(true);
    expect(calls).toEqual([
      {
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-CimInstance Win32_Process -Filter 'ParentProcessId = 1234' | Select-Object -First 1 -ExpandProperty ProcessId)",
        ],
      },
    ]);
  });

  test("selects taskkill for Windows process trees without negative pids", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];

    await Effect.runPromise(
      terminateProcessTree({
        pid: 1234,
        label: "windows runtime",
        isClosed: () => false,
        waitForExit: () => Effect.succeed(true),
        stopTimeoutMs: 10,
        signalDependencies: {
          platform: "win32",
          kill: noopKill,
          runCommand: (command, args) => {
            calls.push({ command, args });
            return noopProcessCommand();
          },
          isAlive: () => calls.length === 0,
        },
      }),
    );

    expect(calls).toEqual([
      {
        command: "taskkill",
        args: ["/pid", "1234", "/t", "/f"],
      },
    ]);
    expect(calls.at(0)?.args).not.toContain("-1234");
  });

  test("signals every Unix descendant process group before the root group", async () => {
    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];

    expect(shouldStartDetachedProcessGroup("linux")).toBe(true);
    expect(shouldStartDetachedProcessGroup("darwin")).toBe(true);
    expect(shouldStartDetachedProcessGroup("win32")).toBe(false);

    await Effect.runPromise(
      terminateProcessTree({
        pid: 1234,
        label: "test runtime",
        isClosed: () => false,
        waitForExit: () => Effect.succeed(signals.length >= 4),
        stopTimeoutMs: 10,
        signalDependencies: {
          platform: "linux",
          kill: (pid, signal) => {
            if (signal === undefined || signal === 0) {
              throw new Error("Expected a process signal.");
            }
            signals.push({ pid, signal });
            return true;
          },
          runCommand: () =>
            Effect.succeed({
              status: 0,
              stderr: Buffer.alloc(0),
              stdout: Buffer.from(["1234 1 1234", "2345 1234 2345", "3456 2345 2345"].join("\n")),
            }),
          isAlive: () => signals.length < 4,
        },
      }),
    );

    expect(signals).toEqual([
      { pid: -2345, signal: "SIGTERM" },
      { pid: -1234, signal: "SIGTERM" },
      { pid: -2345, signal: "SIGKILL" },
      { pid: -1234, signal: "SIGKILL" },
    ]);
  });

  /** Runs a terminal stop with a fake process table. Each signal can end processes. */
  const stopTerminal = async (
    platform: NodeJS.Platform,
    table: string[],
    exitsAt: (signal: NodeJS.Signals, target: number) => number[],
    rootCommandLine = "/bin/zsh -l",
  ) => {
    const live = new Set(table.map((line) => Number(line.split(" ")[0])));
    const signals: Array<[number, NodeJS.Signals]> = [];
    const isAlive = (target: number) =>
      target > 0
        ? live.has(target)
        : table.some((line) => {
            const [pid, , group] = line.split(" ").map(Number);
            return group === -target && live.has(pid!);
          });
    const isClosed = () => !live.has(100);
    await Effect.runPromise(
      terminateProcessTree({
        pid: 100,
        label: "interactive terminal",
        isClosed,
        waitForExit: (timeoutMs) =>
          Effect.promise(async () => {
            const deadline = Date.now() + timeoutMs;
            while (!isClosed() && Date.now() < deadline) await Bun.sleep(1);
            return isClosed();
          }),
        stopTimeoutMs: 40,
        interactiveShell: ["/bin/zsh", "-l"],
        signalDependencies: {
          platform,
          kill: (target, signal) => {
            if (signal === undefined || signal === 0) throw new Error("Expected a signal.");
            signals.push([target, signal]);
            for (const pid of exitsAt(signal, target)) live.delete(pid);
            return true;
          },
          runCommand: (_command, args) => {
            if (platform === "win32") live.clear();
            const output = args.includes("args=") ? `${rootCommandLine}\n` : table.join("\n");
            return Effect.succeed({
              status: 0,
              stderr: Buffer.alloc(0),
              stdout: Buffer.from(output),
            });
          },
          isAlive,
        },
      }),
    );
    return signals;
  };

  test("hangs up a terminal shell only after its programs have exited", async () => {
    // The program in the group of the shell ends its cleanup after the signal.
    const table = ["100 1 100", "200 100 200", "300 100 100"];
    let shellGroupMemberExited = false;
    const signals = await stopTerminal("linux", table, (signal, target) => {
      if (signal === "SIGTERM" && target === -200) return [200];
      if (signal === "SIGTERM" && target === -100) {
        shellGroupMemberExited = true;
        return [300];
      }
      if (signal === "SIGHUP") {
        expect(shellGroupMemberExited).toBe(true);
        return [100];
      }
      return [];
    });

    expect(signals).toEqual([
      [-200, "SIGTERM"],
      [-100, "SIGTERM"],
      [100, "SIGHUP"],
    ]);
  });

  test("sends no SIGHUP while a program of the terminal still runs", async () => {
    const signals = await stopTerminal("darwin", ["100 1 100", "200 100 200"], (signal, target) =>
      signal === "SIGKILL" ? [-target] : [],
    );

    expect(signals).toEqual([
      [-200, "SIGTERM"],
      [-100, "SIGTERM"],
      [-200, "SIGKILL"],
      [-100, "SIGKILL"],
    ]);
  });

  test("sends no SIGHUP to a program that replaced the shell", async () => {
    const signals = await stopTerminal(
      "linux",
      ["100 1 100"],
      (signal) => (signal === "SIGKILL" ? [100] : []),
      "node server.js",
    );

    expect(signals).toEqual([
      [-100, "SIGTERM"],
      [-100, "SIGKILL"],
    ]);
  });

  test("sends no SIGHUP to a shell that ends at SIGTERM or on Windows", async () => {
    expect(await stopTerminal("linux", ["100 1 100"], () => [100])).toEqual([[-100, "SIGTERM"]]);
    expect(await stopTerminal("win32", ["100 1 100"], () => [])).toEqual([]);
  });

  test.skipIf(process.platform === "win32").each([
    [
      "a program of the shell",
      `bash -c 'trap "sleep 0.05; echo CLEANED; exit" TERM; echo READY; while :; do sleep 0.01; done'`,
    ],
    [
      "a program that replaced the shell",
      `exec '${process.execPath}' -e 'process.on("SIGTERM", () => setTimeout(() => { console.log("CLEANED"); process.exit(); }, 50)); setInterval(() => {}, 1000); console.log("READY");'`,
    ],
  ])("lets %s finish its SIGTERM cleanup without SIGKILL", async (_name, line) => {
    const interactiveShell = ["bash", "--norc", "--noprofile", "-i"];
    const shell = Bun.spawn(interactiveShell, {
      detached: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    const reader = shell.stdout.getReader();
    let output = "";
    const readUntil = async (text: string) => {
      while (!output.includes(text)) {
        const { done, value } = await reader.read();
        if (done) break;
        output += new TextDecoder().decode(value);
      }
      return output;
    };
    try {
      shell.stdin.write(`${line}\n`);
      await shell.stdin.flush();
      await readUntil("READY\n");
      await Effect.runPromise(
        terminateProcessTree({
          pid: shell.pid,
          label: "interactive terminal",
          isClosed: () => shell.exitCode !== null || shell.signalCode !== null,
          waitForExit: (timeoutMs) =>
            Effect.promise(() =>
              Promise.race([shell.exited.then(() => true), Bun.sleep(timeoutMs).then(() => false)]),
            ),
          stopTimeoutMs: 2_000,
          interactiveShell,
        }),
      );

      expect(await readUntil("CLEANED\n")).toContain("CLEANED\n");
      expect(shell.signalCode).not.toBe("SIGKILL");
    } finally {
      reader.releaseLock();
      if (shell.exitCode === null && shell.signalCode === null) process.kill(-shell.pid, "SIGKILL");
      await shell.exited;
    }
  });

  test("accepts already-closed process trees without signaling", async () => {
    const signals: unknown[] = [];

    await Effect.runPromise(
      terminateProcessTree({
        pid: 1234,
        label: "already closed",
        isClosed: () => true,
        waitForExit: () => Effect.die(new Error("wait should not be called")),
        stopTimeoutMs: 10,
        signalDependencies: {
          platform: "linux",
          kill: (pid, signal) => {
            signals.push({ pid, signal });
            return true;
          },
          runCommand: noopProcessCommand,
          isAlive: processIsAlive,
        },
      }),
    );

    expect(signals).toEqual([]);
  });

  test("throws an actionable error when the target remains alive after force cleanup", async () => {
    await expect(
      Effect.runPromise(
        terminateProcessTree({
          pid: 4321,
          label: "stubborn child",
          isClosed: () => false,
          waitForExit: () => Effect.succeed(false),
          stopTimeoutMs: 5,
          signalDependencies: {
            platform: "linux",
            kill: noopKill,
            runCommand: noopProcessCommand,
            isAlive: processIsAlive,
          },
        }),
      ),
    ).rejects.toThrow(
      "Timed out waiting 5ms per signal for stubborn child process tree 4321 to stop after SIGTERM and SIGKILL.",
    );
  });

  test("treats already-exited Unix process groups as cleaned up", async () => {
    const error = Object.assign(new Error("missing process"), { code: "ESRCH" });

    await expect(
      Effect.runPromise(
        terminateProcessTree({
          pid: 1234,
          label: "already exited",
          isClosed: () => false,
          waitForExit: () => Effect.succeed(true),
          stopTimeoutMs: 10,
          signalDependencies: {
            platform: "linux",
            kill: () => {
              throw error;
            },
            runCommand: noopProcessCommand,
            isAlive: () => false,
          },
        }),
      ),
    ).resolves.toBeUndefined();
  });

  test("observes child close and removes its listener", async () => {
    const child = new EventEmitter();
    let closed = false;
    const waiting = Effect.runPromise(waitForChildProcessClose(child, () => closed, 100));

    await Promise.resolve();
    expect(child.listenerCount("close")).toBe(1);
    closed = true;
    child.emit("close");
    await expect(waiting).resolves.toBe(true);
    expect(child.listenerCount("close")).toBe(0);
  });
});
