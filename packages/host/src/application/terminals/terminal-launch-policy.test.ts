import { describe, expect, test } from "bun:test";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createTerminalLaunchEnvironment } from "../../infrastructure/terminals/terminal-launch-environment";
import {
  createTerminalLaunchPolicy,
  type TerminalLaunchEnvironmentPort,
} from "./terminal-launch-policy";
import { filesystem } from "./test-support/terminal-service-harness";

const createFakeShell = async (): Promise<{ root: string; shellPath: string }> => {
  const root = await mkdtemp(join(tmpdir(), "odt-terminal-launch-policy-"));
  const shellPath = join(root, "sh");
  await writeFile(shellPath, "#!/bin/sh\n");
  await chmod(shellPath, 0o755);
  return { root, shellPath };
};

describe("terminal launch policy", () => {
  test("canonicalizes the directory and removes control credentials", async () => {
    const { root, shellPath } = await createFakeShell();
    try {
      const processEnv = {
        ODT_HOST_TOKEN: "host-secret",
        OPENDUCKTOR_APP_TOKEN: "app-secret",
        PATH: "/usr/bin",
        SHELL: shellPath,
      };
      const plan = await Effect.runPromise(
        createTerminalLaunchPolicy({
          filesystem,
          environment: createTerminalLaunchEnvironment({
            readEnv: () => processEnv,
            platform: "darwin",
            readUserShell: () => null,
          }),
        }).shell(
          { runnerId: TEST_RUNNER_ID, workingDir: "/repo", context: {} },
          { columns: 80, rows: 24 },
        ),
      );
      expect(plan.cwd).toBe("/canonical/repo");
      expect(plan.shell).toBe(shellPath);
      expect(plan.args).toEqual(["-l"]);
      expect(plan.env.TERM).toBe("xterm-256color");
      expect(plan.env.ODT_HOST_TOKEN).toBeUndefined();
      expect(plan.env.OPENDUCKTOR_APP_TOKEN).toBeUndefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  const shell = { shell: "/bin/zsh", args: ["-l"], env: { TERM: "xterm" } };
  const environment: TerminalLaunchEnvironmentPort = {
    shell: () => Effect.succeed(shell),
    command: (commandLines) =>
      Effect.succeed({
        shell,
        command: { shell: "/bin/zsh", args: ["-ilc", commandLines.join("\n")], env: {} },
      }),
  };

  test("rejects a non-directory and does not select another path", async () => {
    const nonDirectory = { ...filesystem, stat: () => Effect.succeed({ isDirectory: false }) };
    const failure = await Effect.runPromise(
      Effect.flip(
        createTerminalLaunchPolicy({ filesystem: nonDirectory, environment }).shell(
          { runnerId: TEST_RUNNER_ID, workingDir: "/file", context: {} },
          { columns: 80, rows: 24 },
        ),
      ),
    );

    expect(failure.code).toBe("working_directory_not_directory");
  });

  test("plans the command and the shell after it in the same directory and grid", async () => {
    const plans = await Effect.runPromise(
      createTerminalLaunchPolicy({ filesystem, environment }).command(
        { runnerId: TEST_RUNNER_ID, workingDir: "/repo", context: {} },
        { columns: 100, rows: 30 },
        ["bun install", "bun test"],
      ),
    );

    expect(plans).toEqual({
      command: {
        shell: "/bin/zsh",
        args: ["-ilc", "bun install\nbun test"],
        env: {},
        cwd: "/canonical/repo",
        grid: { columns: 100, rows: 30 },
      },
      shell: {
        shell: "/bin/zsh",
        args: ["-l"],
        env: { TERM: "xterm" },
        cwd: "/canonical/repo",
        grid: { columns: 100, rows: 30 },
      },
    });
  });
});
