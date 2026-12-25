import { afterEach, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { knownRuntimeKindValues } from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { createSourceRuntimeDistribution } from "../../adapters/runtimes/runtime-distribution";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createHostEventBus } from "../../events/host-event-bus";
import { MACHINE_OUTPUT_ENV } from "../../infrastructure/process/process-environment";
import { TerminalPtyError } from "../../ports/terminal-pty-port";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { embeddedRunnerId } from "../../test-support/embedded-runner";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const EXECUTABLES = { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy" };

/** The variables that the host adds for one command, and those of the shell of a fake command. */
const ADDED_VARIABLES = new Set([
  ...Object.keys(MACHINE_OUTPUT_ENV),
  "GIT_OPTIONAL_LOCKS",
  "GIT_TERMINAL_PROMPT",
  "OPENCODE_PASSWORD",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
]);
const CLAUDE_SDK_VARIABLE = /^(CLAUDE_|ENABLE_CLAUDEAI_|BUN_ENABLE_)/;
const isUserVariable = ([name]: [string, string]) =>
  !ADDED_VARIABLES.has(name) && !CLAUDE_SDK_VARIABLE.test(name);

/** Writes commands that only the login shell PATH has. Each start records its environment. */
const writeUserCommands = async (root: string) => {
  const bin = path.join(root, "user-bin");
  const starts = path.join(root, "starts");
  await mkdir(bin);
  await mkdir(starts);
  for (const command of ["git", ...Object.values(EXECUTABLES)]) {
    // Git answers `true` when the host asks if a folder is a repository.
    const answer = command === "git" ? "true" : "version 99.0.0";
    const start = `'${starts}/${command}-'$$`;
    await writeFile(
      path.join(bin, command),
      `#!/bin/sh\n/usr/bin/env > ${start}.tmp\n/bin/mv ${start}.tmp ${start}.env\necho '${answer}'\n`,
    );
    await chmod(path.join(bin, command), 0o755);
  }
  /** Gives the starts since the last call: the command, and the user part of its environment. */
  const takeStarts = async () => {
    const files = (await readdir(starts)).filter((name) => name.endsWith(".env"));
    return Promise.all(
      files.map(async (name) => {
        const text = await readFile(path.join(starts, name), "utf8");
        await rm(path.join(starts, name));
        const variables = text
          .trimEnd()
          .split("\n")
          .map((line): [string, string] => {
            const end = line.indexOf("=");
            return [line.slice(0, end), line.slice(end + 1)];
          });
        return {
          command: name.slice(0, name.lastIndexOf("-")),
          environment: Object.fromEntries(variables.filter(isUserVariable)),
        };
      }),
    );
  };
  return { bin, takeStarts };
};

/** Must stay below the time limit of the test, so the test can dispose its host. */
const RUNTIME_WAIT_MS = 3_000;

/** Gives an Effect that waits until the host reported a failed start of every runtime. */
const watchRuntimeFailures = () => {
  const starting = new Set<string>(knownRuntimeKindValues);
  const failed = Deferred.makeUnsafe<void>();
  const eventBus = createHostEventBus({
    report: ({ cause }) => {
      throw new Error("Host event delivery failed.", { cause });
    },
  });
  eventBus.subscribe("openducktor://runtime-changed", ({ channel, payload }) => {
    if (channel !== "openducktor://runtime-changed" || payload.type !== "runtime_changed") return;
    if (payload.status.state === "error") starting.delete(payload.status.kind);
    if (starting.size === 0) Deferred.doneUnsafe(failed, Effect.void);
  });
  const runtimesFailed = Deferred.await(failed).pipe(
    Effect.timeoutOrElse({
      duration: RUNTIME_WAIT_MS,
      orElse: () => Effect.fail(new Error(`No failed start of: ${[...starting].join(", ")}.`)),
    }),
  );
  return { eventBus, runtimesFailed };
};

/** A host with every runtime enabled. The test gives the result of each login shell probe. */
const createHost = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-process-env-")));
  directories.push(root);
  const configRoot = path.join(root, "config");
  await mkdir(configRoot);
  const commands = await writeUserCommands(root);
  const paths = {
    claude: path.join(commands.bin, EXECUTABLES.claude),
    codex: path.join(commands.bin, EXECUTABLES.codex),
    opencode: path.join(commands.bin, EXECUTABLES.opencode),
    antigravity: path.join(commands.bin, EXECUTABLES.antigravity),
  };
  const config = createDefaultGlobalConfig();
  for (const kind of knownRuntimeKindValues) {
    config.agentRuntimes[kind].enabled = true;
    config.agentRuntimes[kind].executablePath = paths[kind];
  }
  await writeFile(path.join(configRoot, "config.json"), JSON.stringify(config));
  const firstShellPath = Deferred.makeUnsafe<string>();
  const shellPaths = [
    Deferred.await(firstShellPath),
    Effect.succeed(`${commands.bin}:/refreshed/bin`),
  ];
  const terminals: Record<string, string>[] = [];
  const { eventBus, runtimesFailed } = watchRuntimeFailures();
  const opening = Effect.runPromise(
    createNodeEffectHostCommandRouter({
      configDirScope: "test",
      eventBus,
      lifecycleLogger: { error: () => Effect.void, info: () => Effect.void },
      mcpBridgeDiscoveryMode: "production",
      onBackgroundFailure: () => Effect.void,
      processEnvironmentInput: {
        baseEnv: {
          HOME: root,
          KEPT: "kept",
          OPENDUCKTOR_CONFIG_DIR: configRoot,
          PATH: "/gui/bin",
        },
        readLoginShellPath: () => shellPaths.shift() ?? Effect.die("Unexpected login shell."),
        readUserShell: () => "/bin/sh",
      },
      taskEventPublicationReporter: { report: () => Effect.void },
      runtimeDistribution: createSourceRuntimeDistribution(
        path.resolve(import.meta.dir, "../../../../.."),
      ),
      taskStore: createTaskStoreTestDouble({}),
      terminalPty: {
        start: ({ env }) => {
          terminals.push(env);
          return Effect.fail(
            new TerminalPtyError({
              code: "spawn_failed",
              operation: "start",
              message: "The test starts no terminal.",
            }),
          );
        },
      },
      processNativeDirectory: "/missing-process-native",
      browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
    }),
  );
  const environmentWith = (searchPath: string) => ({
    HOME: root,
    KEPT: "kept",
    OPENDUCKTOR_CONFIG_DIR: configRoot,
    PATH: searchPath,
    SHELL: "/bin/sh",
  });
  return {
    root,
    commands,
    paths,
    opening,
    runtimesFailed,
    terminals,
    environmentWith,
    firstShellPath,
  };
};

const names = (starts: { command: string }[]) =>
  [...new Set(starts.map(({ command }) => command))].toSorted();

// The fake commands are shell scripts, and Windows runs no login shell.
test.skipIf(process.platform === "win32")(
  "each process start gets the inherited environment with the PATH of the login shell",
  async () => {
    const host = await createHost();
    const { root, commands, paths, opening, terminals } = host;
    Deferred.doneUnsafe(host.firstShellPath, Effect.succeed(commands.bin));
    const router = await opening;
    try {
      await Effect.runPromise(router.initialize());
      const runnerId = await embeddedRunnerId(router);
      const checkRuntimes = Effect.asVoid(
        invokeHostCommand(router, "runtime_executables_check", {
          runnerId,
          mode: "validate",
          paths,
        }),
      );
      // The fake runtimes end at once, so each start fails after its process recorded a start.
      await Effect.runPromise(host.runtimesFailed);
      const runtimeStarts = await commands.takeStarts();
      await Effect.runPromise(checkRuntimes);
      const checks = await commands.takeStarts();
      await Effect.runPromise(invokeHostCommand(router, "git_check", { runnerId }));
      const gitCheck = await commands.takeStarts();
      for (const runtimeKind of knownRuntimeKindValues) {
        const input = { runnerId, repoPath: root, runtimeKind };
        await Effect.runPromise(
          Effect.exit(
            invokeHostCommand(router, "agent_runtime_preview_models", { runnerId, input }),
          ),
        );
      }
      const previews = await commands.takeStarts();
      await Effect.runPromise(
        Effect.exit(
          invokeHostCommand(router, "terminal_create", { runnerId, workingDir: root, context: {} }),
        ),
      );
      await Effect.runPromise(invokeHostCommand(router, "path_check", { runnerId, force: true }));
      await Effect.runPromise(checkRuntimes);
      const checksAfterRefresh = await commands.takeStarts();

      const runtimeCommands = Object.values(EXECUTABLES).toSorted();
      expect([runtimeStarts, checks, gitCheck, previews, checksAfterRefresh].map(names)).toEqual([
        runtimeCommands,
        runtimeCommands,
        ["git"],
        [...runtimeCommands, "git"].toSorted(),
        runtimeCommands,
      ]);
      const first = host.environmentWith(`${commands.bin}:/gui/bin`);
      for (const { environment } of [...runtimeStarts, ...checks, ...gitCheck, ...previews])
        expect(environment).toEqual(first);
      const refreshed = host.environmentWith(`${commands.bin}:/refreshed/bin:/gui/bin`);
      for (const { environment } of checksAfterRefresh) expect(environment).toEqual(refreshed);
      // A terminal uses the shell of the account.
      expect(terminals).toEqual([
        { ...first, SHELL: expect.any(String), TERM: "xterm-256color", COLORTERM: "truecolor" },
      ]);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  },
);

test.skipIf(process.platform === "win32")(
  "the host opens after its login shell ended",
  async () => {
    const { commands, opening, firstShellPath } = await createHost();
    let open = false;
    const opened = opening.then((router) => {
      open = true;
      return router;
    });
    await Bun.sleep(50);
    expect(open).toBe(false);

    Deferred.doneUnsafe(firstShellPath, Effect.succeed(commands.bin));

    await Effect.runPromise((await opened).dispose());
  },
);
