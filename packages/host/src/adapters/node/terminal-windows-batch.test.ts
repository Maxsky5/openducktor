import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Effect } from "effect";
import type { TerminalCommandLines } from "../../application/terminals/terminal-command";
import { createTerminalLaunchEnvironment } from "../../infrastructure/terminals/terminal-launch-environment";
import { prepareWindowsBatch } from "./terminal-windows-batch";

const runLines = async (lines: TerminalCommandLines) => {
  const cwd = await mkdtemp(join(tmpdir(), "odt windows batch-"));
  try {
    // npm, pnpm, and yarn are batch files on Windows, like this program.
    await writeFile(join(cwd, "step.cmd"), "@echo off\r\necho step %*\r\nexit /b %STATUS%\r\n");
    const { command } = await Effect.runPromise(
      createTerminalLaunchEnvironment({ readEnv: () => process.env }).command(lines),
    );
    const batch = await Effect.runPromise(prepareWindowsBatch(command.windowsBatchScript ?? ""));
    // The search path finds the program, as it finds npm.
    const pathName =
      Object.keys(command.env).find((name) => name.toUpperCase() === "PATH") ?? "Path";
    const result = spawnSync(command.shell, [batch.commandLine], {
      cwd,
      env: {
        ...command.env,
        [pathName]: [cwd, command.env[pathName]].join(delimiter),
        STATUS: "0",
      },
      encoding: "utf8",
      windowsVerbatimArguments: true,
    });
    await Effect.runPromise(batch.dispose);
    return {
      exitCode: result.status,
      errors: result.stderr,
      output: result.stdout.trim().split(/\s*\r\n/u),
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};

test.skipIf(process.platform !== "win32")(
  "runs the lines after a batch file on Windows",
  async () => {
    expect(
      await runLines([
        "step one",
        'step "two && 2" && step three',
        "if exist step.cmd (step four) else (step never)",
        "step five > log.txt",
        "type log.txt",
        "step six | findstr six",
        "set X=seven",
        "mkdir app",
        "cd app",
        '"..\\step.cmd" %X%',
      ]),
    ).toEqual({
      exitCode: 0,
      errors: "",
      output: [
        "step one",
        'step "two && 2"',
        "step three",
        "step four",
        "step five",
        "step six",
        "step seven",
      ],
    });
  },
);

test.skipIf(process.platform !== "win32")(
  "stops at a batch file that fails on Windows",
  async () => {
    expect(await runLines(["step one", "set STATUS=3", "step two", "step never"])).toEqual({
      exitCode: 3,
      errors: "",
      output: ["step one", "step two"],
    });
  },
);
