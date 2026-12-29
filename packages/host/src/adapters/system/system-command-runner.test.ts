import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, jest, spyOn, test } from "bun:test";
import { ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit, Fiber } from "effect";
import {
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../../interface/router/host-command-router";
import { causeToHostBoundaryError, HostOperationError } from "../../effect/host-errors";
import type { SystemCommandRunOptions } from "../../ports/system-command-port";
import { createSystemCommandRunner } from "./system-command-runner";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const withTempDir = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "odt-system-command-"));
  try {
    await run(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

type CommandChildFixture = {
  args: string[];
  ready: Promise<void>;
  stopAttempted: Promise<void>;
  stopSignals: readonly (NodeJS.Signals | number | undefined)[];
  readonly child: ChildProcess | undefined;
  readonly closed: boolean;
};

const withCommandChild = async (
  termination: "fail" | "escalate" | "graceful",
  run: (fixture: CommandChildFixture) => Promise<void>,
): Promise<void> => {
  const marker = randomUUID();
  const originalEmit = ChildProcess.prototype.emit;
  let child: ChildProcess | undefined;
  let closed = false;
  let onReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    onReady = resolve;
  });
  const stopAttempted = Promise.withResolvers<void>();
  const stopSignals: (NodeJS.Signals | number | undefined)[] = [];
  let resolveClose!: () => void;
  const closure = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  const onClose = () => {
    closed = true;
    resolveClose();
  };
  const spy = spyOn(ChildProcess.prototype, "emit").mockImplementation(function (
    this: ChildProcess,
    event: string | symbol,
    ...args: unknown[]
  ) {
    const result = originalEmit.call(this, event, ...args);
    if (event !== "spawn" || this.spawnargs.at(-1) !== marker) return result;
    // Capture only the child launched with this fixture's unique argument.
    // oxlint-disable-next-line typescript/no-this-alias
    child = this;
    this.once("close", onClose);
    this.stdout?.once("data", onReady);
    if (termination !== "graceful") {
      const kill = this.kill.bind(this);
      this.kill = (signal) => {
        stopSignals.push(signal);
        stopAttempted.resolve();
        return termination === "escalate" && kill(signal);
      };
    }
    return result;
  });
  let teardownTimeout: ReturnType<typeof setTimeout> | undefined;
  if (termination !== "graceful") jest.useFakeTimers();
  try {
    const ignoreTerm = termination === "escalate" ? "process.on('SIGTERM',()=>{});" : "";
    await run({
      args: [
        "-e",
        `${ignoreTerm}process.stdout.write('ready');setInterval(()=>{process.stdout.write('x');process.stderr.write('y')},10);setTimeout(()=>process.exit(0),4000)`,
        marker,
      ],
      ready,
      stopAttempted: stopAttempted.promise,
      stopSignals,
      get child() {
        return child;
      },
      get closed() {
        return closed;
      },
    });
  } finally {
    if (termination !== "graceful") jest.useRealTimers();
    try {
      if (child && !closed) {
        ChildProcess.prototype.kill.call(child, "SIGKILL");
        await Promise.race([
          closure,
          new Promise<never>((_, reject) => {
            teardownTimeout = setTimeout(
              () => reject(new Error(`Test child ${child?.pid} did not close after SIGKILL.`)),
              1000,
            );
          }),
        ]);
      }
    } finally {
      clearTimeout(teardownTimeout);
      child?.stdout?.off("data", onReady);
      child?.off("close", onClose);
      spy.mockRestore();
    }
  }
};

const expireStopDeadlines = async (fixture: CommandChildFixture): Promise<void> => {
  await fixture.stopAttempted;
  jest.advanceTimersByTime(500);
  // Let the first expired deadline resume the process cleanup before expiring the second.
  await Promise.resolve();
  jest.advanceTimersByTime(500);
};

describe("createSystemCommandRunner", () => {
  test("isolates termination failure and awaits emergency child closure", async () => {
    let ownedPid: number | undefined;
    await withCommandChild("fail", async (fixture) => {
      const unrelated = spawn(process.execPath, ["-e", "setTimeout(()=>process.exit(0),4000)"], {
        stdio: "ignore",
      });
      const unrelatedClosed = new Promise<void>((resolve) =>
        unrelated.once("close", () => resolve()),
      );
      try {
        await new Promise<void>((resolve) => unrelated.once("spawn", () => resolve()));
        expect(unrelated.kill("SIGKILL")).toBe(true);
      } finally {
        ChildProcess.prototype.kill.call(unrelated, "SIGKILL");
        await unrelatedClosed;
      }
      const command = Effect.runPromiseExit(
        createSystemCommandRunner().runCommandAllowFailure(process.execPath, fixture.args, {
          maxStdoutBytes: 8,
        }),
      );
      await expireStopDeadlines(fixture);
      const exit = await command;
      expect(Exit.isFailure(exit)).toBe(true);
      ownedPid = fixture.child?.pid;
      expect(ownedPid).toBeDefined();
      expect(() => process.kill(ownedPid!, 0)).not.toThrow();
    });
    expect(() => process.kill(ownedPid!, 0)).toThrow();
  });

  for (const path of ["timeout", "interruption", "overflow"] as const) {
    test(`awaits process and stream closure after ${path}`, async () => {
      await withCommandChild(path === "overflow" ? "escalate" : "graceful", async (fixture) => {
        const options: SystemCommandRunOptions = { timeoutMs: path === "timeout" ? 300 : 3000 };
        if (path === "overflow") options.maxStdoutBytes = 8;
        if (path === "timeout") jest.useFakeTimers();
        const fiber = Effect.runFork(
          createSystemCommandRunner().runCommandAllowFailure(
            process.execPath,
            fixture.args,
            options,
          ),
        );
        try {
          await fixture.ready;
          const { child } = fixture;
          if (path === "timeout") jest.advanceTimersByTime(300);
          if (path === "interruption") await Effect.runPromise(Fiber.interrupt(fiber));
          if (path === "overflow") {
            await fixture.stopAttempted;
            jest.advanceTimersByTime(500);
          }
          const exit = await Effect.runPromise(Fiber.await(fiber));
          expect(Exit.isFailure(exit)).toBe(true);
          if (path === "overflow") {
            expect(fixture.stopSignals).toEqual(
              process.platform === "win32" ? ["SIGTERM"] : ["SIGTERM", "SIGKILL"],
            );
          }
          expect(fixture.closed).toBe(true);
          expect(child?.stdout?.destroyed).toBe(true);
          expect(child?.stderr?.destroyed).toBe(true);
          expect(child?.stdout?.listenerCount("data")).toBe(0);
          expect(child?.stderr?.listenerCount("data")).toBe(0);
          expect(child?.listenerCount("error")).toBe(0);
          expect(child?.listenerCount("close")).toBe(0);
          expect(() => process.kill(child!.pid!, 0)).toThrow();
        } finally {
          try {
            await Effect.runPromise(Fiber.interrupt(fiber));
          } finally {
            if (path === "timeout") jest.useRealTimers();
          }
        }
      });
    });
  }

  for (const [failurePath, expectedMessage] of [
    ["timeout", "Timed out running"],
    ["overflow", "more than 8 bytes"],
    ["interruption", "interrupted"],
  ] as const) {
    test(`reports ${failurePath} and cleanup failure to the host caller`, async () => {
      await withCommandChild("fail", async (fixture) => {
        const options: SystemCommandRunOptions = {
          timeoutMs: failurePath === "timeout" ? 100 : 3000,
        };
        if (failurePath === "overflow") options.maxStdoutBytes = 8;
        const effectRouter = createEffectHostCommandRouter({
          runnerId: TEST_RUNNER_ID,
          handlers: {
            system_get_platform: () =>
              createSystemCommandRunner()
                .runCommandAllowFailure(process.execPath, fixture.args, options)
                .pipe(Effect.as("darwin")),
          },
        });
        let error: unknown;
        if (failurePath === "interruption") {
          const fiber = Effect.runFork(
            invokeHostCommand(effectRouter, "system_get_platform", { runnerId: TEST_RUNNER_ID }),
          );
          await fixture.ready;
          const interrupted = Effect.runPromise(Fiber.interrupt(fiber));
          await expireStopDeadlines(fixture);
          await interrupted;
          const exit = await Effect.runPromise(Fiber.await(fiber));
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            expect(Cause.hasInterrupts(exit.cause)).toBe(true);
            error = causeToHostBoundaryError(exit.cause);
          }
        } else {
          const failure = invokeHostCommand(
            toPromiseHostCommandRouter(effectRouter),
            "system_get_platform",
            { runnerId: TEST_RUNNER_ID },
          ).then(
            () => null,
            (cause: unknown) => cause,
          );
          if (failurePath === "timeout") {
            await fixture.ready;
            jest.advanceTimersByTime(100);
          }
          await expireStopDeadlines(fixture);
          error = await failure;
        }
        expect(error).toBeInstanceOf(HostOperationError);
        if (error instanceof HostOperationError) {
          expect(error.message).toContain(expectedMessage);
          expect(error.message).toContain("Failed to stop command");
          expect(error.details).toMatchObject({ command: process.execPath });
          if (failurePath === "timeout") {
            expect(error.operation).toBe("systemCommand.runCommandAllowFailure");
            expect(error.details).toMatchObject({ timeoutMs: 100 });
          }
        }
        const { child } = fixture;
        expect(child?.stdout?.destroyed).toBe(true);
        expect(child?.stderr?.destroyed).toBe(true);
        expect(child?.stderr?.listenerCount("data")).toBe(0);
      });
    });
  }

  test("returns binary stdout as base64 and stops oversized output", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => process.env,
      platform: process.platform,
    });
    const args = ["-e", "process.stdout.write(Buffer.from([0, 255, 128, 1]))"];
    const result = await Effect.runPromise(
      port.runCommandAllowFailure("bun", args, { stdoutEncoding: "base64", maxStdoutBytes: 4 }),
    );
    expect(result.stdout).toBe(Buffer.from([0, 255, 128, 1]).toString("base64"));
    await expect(
      Effect.runPromise(
        port.runCommandAllowFailure("bun", args, { stdoutEncoding: "base64", maxStdoutBytes: 3 }),
      ),
    ).rejects.toThrow("more than 3 bytes");
  });

  test("preserves a nonzero process exit code", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => process.env,
      platform: process.platform,
    });

    const result = await Effect.runPromise(
      port.runCommandAllowFailure("bun", ["-e", "process.exit(8)"]),
    );

    expect(result).toMatchObject({ ok: false, exitCode: 8 });
  });

  test("passes the explicit environment to spawned commands", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => ({
        PATH: process.env.PATH,
        OPENDUCKTOR_TEST_VALUE: "from-host-env",
      }),
      platform: process.platform,
    });

    const result = await Effect.runPromise(
      port.runCommandAllowFailure("bun", ["-e", "console.log(process.env.OPENDUCKTOR_TEST_VALUE)"]),
    );

    expect(result.ok).toBe(true);
    expect(result.stdout.trim()).toBe("from-host-env");
  });

  test("per-command environment overrides inherited values", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => ({
        PATH: process.env.PATH,
        FORCE_COLOR: "1",
        CLICOLOR_FORCE: "1",
        NO_COLOR: "0",
      }),
      platform: process.platform,
    });

    const result = await Effect.runPromise(
      port.runCommandAllowFailure(
        "bun",
        [
          "-e",
          "console.log([process.env.FORCE_COLOR, process.env.CLICOLOR_FORCE, process.env.NO_COLOR].join('|'))",
        ],
        {
          env: {
            FORCE_COLOR: "0",
            CLICOLOR_FORCE: "0",
            NO_COLOR: "1",
          },
        },
      ),
    );

    expect(result.ok).toBe(true);
    expect(result.stdout.trim()).toBe("0|0|1");
  });

  test("disables terminal color for version reads", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => ({
        PATH: process.env.PATH,
        CLICOLOR: "1",
        CLICOLOR_FORCE: "1",
        FORCE_COLOR: "1",
        NO_COLOR: "0",
      }),
      platform: process.platform,
    });

    const version = await Effect.runPromise(
      port.versionCommand("bun", ["-e", "console.log(JSON.stringify(process.env))"], {
        env: {
          FORCE_COLOR: "1",
          NO_COLOR: "0",
          OPENDUCKTOR_VERSION_TEST: "kept",
        },
      }),
    );

    expect(JSON.parse(version ?? "{}")).toMatchObject({
      CLICOLOR: "0",
      CLICOLOR_FORCE: "0",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      OPENDUCKTOR_VERSION_TEST: "kept",
    });
  });

  test("fails before spawn when command discovery cannot resolve the executable", async () => {
    const port = createSystemCommandRunner({
      readEnv: () => ({ PATH: "" }),
      platform: "linux",
    });

    await expect(
      Effect.runPromise(port.runCommandAllowFailure("missing-tool", [])),
    ).rejects.toThrow("Command missing-tool not found.");
  });

  test.skipIf(process.platform === "win32")(
    "keeps an app that stays open running in its own process group",
    async () => {
      await withTempDir(async (root) => {
        const pidFile = join(root, "pid");
        const port = createSystemCommandRunner();

        const result = await Effect.runPromise(
          port.runCommandAllowFailure("sh", ["-c", 'echo $$ > "$0"; exec sleep 30', pidFile], {
            staysOpen: true,
            timeoutMs: 500,
          }),
        );

        expect(result.ok).toBe(true);
        const pid = Number(await readFile(pidFile, "utf8"));
        // A negative ID names a process group, so this fails when the app stopped or shares a group.
        expect(process.kill(-pid, "SIGKILL")).toBe(true);
      });
    },
  );

  test("reports an app that fails when it starts", async () => {
    const port = createSystemCommandRunner();

    const result = await Effect.runPromise(
      port.runCommandAllowFailure(process.execPath, ["-e", "process.exit(3)"], {
        staysOpen: true,
      }),
    );

    expect(result).toMatchObject({ ok: false, exitCode: 3 });
  });

  test.skipIf(process.platform === "win32")(
    "reads the environment for each command, so a later PATH applies",
    async () => {
      let env: NodeJS.ProcessEnv = { PATH: "" };
      const port = createSystemCommandRunner({ readEnv: () => env, platform: process.platform });

      const before = await Effect.runPromise(port.resolveCommandPath("sh"));
      env = { PATH: "/bin:/usr/bin" };
      const after = await Effect.runPromise(port.resolveCommandPath("sh"));

      expect(before).toBeNull();
      expect(after).toMatch(/\/sh$/);
    },
  );

  test("runs Windows cmd and bat launchers with arguments on native Windows", async () => {
    if (process.platform !== "win32") {
      return;
    }

    await withTempDir(async (root) => {
      const toolDir = join(root, "tool dir");
      await mkdir(toolDir);
      const cmd = join(toolDir, "echo-tool.cmd");
      const bat = join(toolDir, "echo-bat.bat");
      await writeFile(cmd, "@echo off\r\necho cmd:%~1:%~2\r\n");
      await writeFile(bat, "@echo off\r\necho bat:%~1:%~2\r\n");

      const port = createSystemCommandRunner({
        readEnv: () => ({ PATH: toolDir, PATHEXT: ".CMD;.BAT", ComSpec: process.env.ComSpec }),
        platform: "win32",
      });

      const cmdResult = await Effect.runPromise(
        port.runCommandAllowFailure("echo-tool", ["one", "two words"]),
      );
      const batResult = await Effect.runPromise(
        port.runCommandAllowFailure("echo-bat", ["alpha", "beta words"]),
      );

      expect(cmdResult.ok).toBe(true);
      expect(cmdResult.stdout.trim()).toBe("cmd:one:two words");
      expect(batResult.ok).toBe(true);
      expect(batResult.stdout.trim()).toBe("bat:alpha:beta words");
    });
  });

  test("round-trips Windows batch arguments containing cmd metacharacters on native Windows", async () => {
    if (process.platform !== "win32") {
      return;
    }

    await withTempDir(async (root) => {
      const outputPath = join(root, "args.txt");
      const command = join(root, "print-args.cmd");
      await writeFile(
        command,
        [
          "@echo off",
          "setlocal DisableDelayedExpansion",
          'set "ARG1=%~1"',
          'set "ARG2=%~2"',
          'set "ARG3=%~3"',
          'set "ARG4=%~4"',
          'set "ARG5=%~5"',
          'set "ARG6=%~6"',
          'set "ARG7=%~7"',
          `> "${outputPath}" (`,
          "set ARG1",
          "set ARG2",
          "set ARG3",
          "set ARG4",
          "set ARG5",
          "set ARG6",
          "set ARG7",
          ")",
        ].join("\r\n"),
      );

      const port = createSystemCommandRunner({
        readEnv: () => ({ PATH: root, PATHEXT: ".CMD", ComSpec: process.env.ComSpec }),
        platform: "win32",
      });
      const args = [
        "two words",
        "percent=%APPDATA%",
        "amp=a&b",
        "pipe=a|b",
        "redir=a<b>c",
        "paren=(x)",
        "bang=a!b",
      ];

      const result = await Effect.runPromise(port.runCommandAllowFailure("print-args", args));

      expect(result.ok).toBe(true);
      expect(await readFile(outputPath, "utf8")).toContain(
        [
          "ARG1=two words",
          "ARG2=percent=%APPDATA%",
          "ARG3=amp=a&b",
          "ARG4=pipe=a|b",
          "ARG5=redir=a<b>c",
          "ARG6=paren=(x)",
          "ARG7=bang=a!b",
        ].join("\r\n"),
      );
    });
  });
});
