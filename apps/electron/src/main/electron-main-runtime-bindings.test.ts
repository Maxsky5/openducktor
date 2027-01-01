import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CodexSessionHistoryError,
  LocalImageUnavailableError,
  OpenDucktorLogPersistenceError,
} from "@openducktor/host";
import { Effect } from "effect";
import { createElectronMainLogger, type ElectronMainLogger } from "./electron-main-logger";
import { createElectronMainRuntimeBindings } from "./electron-main-runtime-bindings";

const logPersistenceError = (message: string) =>
  new OpenDucktorLogPersistenceError({
    message,
    operation: "append",
    path: "/tmp/openducktor.log",
    cause: null,
  });

describe("createElectronMainRuntimeBindings", () => {
  test("returns both image failures and logs an unknown failure even with the same message", async () => {
    const errors: unknown[] = [];
    const bindings = createElectronMainRuntimeBindings({
      error: (_, error) => Effect.sync(() => errors.push(error)),
      info: () => Effect.void,
      warn: () => Effect.void,
    });
    const unavailable = new LocalImageUnavailableError({ message: "Missing file" });
    const unexpected = new Error(unavailable.message);
    for (const error of [unavailable, unexpected]) {
      await expect(bindings.runHostCommand("local_image_read", Effect.fail(error))).rejects.toBe(
        error,
      );
    }
    expect(errors).toEqual([unexpected]);
  });

  test("writes app update logs to the main logger", async () => {
    const infos: string[] = [];
    const logger: ElectronMainLogger = {
      error: () => Effect.void,
      info: (message) => Effect.sync(() => infos.push(message)),
      warn: () => Effect.void,
    };
    const bindings = createElectronMainRuntimeBindings(logger);

    await bindings.appUpdateLogger.info("update check completed");
    expect(infos).toEqual(["update check completed"]);
  });

  test("persists rejected host commands before returning the original failure", async () => {
    const configDirectory = await mkdtemp(path.join(tmpdir(), "openducktor-host-command-log-"));
    const command = "agent.session.history";
    const failure = new CodexSessionHistoryError({
      message: "Codex returned invalid conversation history.",
      failure: {
        code: "invalid_runtime_response",
        summary: "Codex returned invalid conversation history.",
        detail: "Codex thread/turns/list response data[0] must be an object",
        diagnosticId: "diagnostic-1",
        method: "thread/turns/list",
        pageCursor: null,
      },
      runtimeId: "runtime-1",
      threadId: "thread-1",
    });
    const expectedLogMessage = `ERROR Electron host command '${command}' failed`;
    let consoleOutput = "";

    try {
      const logger = await Effect.runPromise(
        createElectronMainLogger({
          env: { NO_COLOR: "1", OPENDUCKTOR_CONFIG_DIR: configDirectory },
          now: () => new Date(2026, 6, 19, 1, 0, 47, 280),
          stream: {
            write(chunk) {
              consoleOutput += chunk;
            },
          },
        }),
      );
      const bindings = createElectronMainRuntimeBindings(logger);

      await expect(bindings.runHostCommand(command, Effect.fail(failure))).rejects.toBe(failure);

      const persisted = await readFile(
        path.join(configDirectory, "logs", "openducktor-electron-2026-07-19.log"),
        "utf8",
      );
      expect(consoleOutput).toContain(expectedLogMessage);
      expect(consoleOutput).toContain(failure.message);
      expect(consoleOutput).toContain("diagnostic-1");
      expect(persisted).toContain(expectedLogMessage);
      expect(persisted).toContain(failure.message);
      expect(persisted).toContain("diagnostic-1");
    } finally {
      await rm(configDirectory, { force: true, recursive: true });
    }
  });

  test("preserves host command and persistence failures together", async () => {
    const command = "runtime.session.context-usage";
    const commandFailure = new Error("Codex session was released");
    const persistenceFailure = logPersistenceError("openducktor.logs.append failed");
    const logger: ElectronMainLogger = {
      error: () => Effect.fail(persistenceFailure),
      info: () => Effect.void,
      warn: () => Effect.void,
    };
    const bindings = createElectronMainRuntimeBindings(logger);

    await expect(
      bindings.runHostCommand(command, Effect.fail(commandFailure)),
    ).rejects.toMatchObject({
      _tag: "ElectronOperationError",
      operation: "electron.main.host-command",
      cause: commandFailure,
      details: {
        command,
        commandFailure,
        persistenceFailure,
      },
    });
  });

  test("rejects host commands admitted after shutdown starts", async () => {
    const logger: ElectronMainLogger = {
      error: () => Effect.void,
      info: () => Effect.void,
      warn: () => Effect.void,
    };
    const bindings = createElectronMainRuntimeBindings(logger);
    let commandRan = false;

    await bindings.drainHostCommands();

    await expect(
      bindings.runHostCommand(
        "task.list",
        Effect.sync(() => {
          commandRan = true;
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "ElectronOperationError",
      operation: "electron.main.host-command",
      details: { command: "task.list", reason: "shutdown-started" },
    });
    expect(commandRan).toBe(false);
  });
});
