import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TerminalServiceError } from "../../application/terminals/terminal-service-error";
import { createTerminalCommandHandlers } from "./terminal-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const closeInput = { runnerId: TEST_RUNNER_ID, terminalId: "terminal-1", confirmTerminate: false };

type TerminalCommandService = Parameters<typeof createTerminalCommandHandlers>[0];

const createService = <Overrides extends Partial<TerminalCommandService>>(
  overrides: Overrides,
): TerminalCommandService => ({
  restart: () => Effect.die("restart is not configured for this test"),
  close: () => Effect.die("close is not configured for this test"),
  create: () => Effect.die("create is not configured for this test"),
  list: () => Effect.die("list is not configured for this test"),
  preparePathInput: () => Effect.die("preparePathInput is not configured for this test"),
  ...overrides,
});

const invokeClose = (service: TerminalCommandService) =>
  Effect.runPromise(createTerminalCommandHandlers(service).terminal_close(closeInput));

const invokePreparePathInput = (service: TerminalCommandService) => {
  const input = { runnerId: TEST_RUNNER_ID, terminalId: "terminal-1", paths: ["/tmp/image.png"] };
  return Effect.runPromise(
    createTerminalCommandHandlers(service).terminal_prepare_path_input(input),
  );
};

describe("createTerminalCommandHandlers", () => {
  test("delegates path-input preparation to the host terminal", async () => {
    const service = createService({
      preparePathInput: () => Effect.succeed({ text: "'/tmp/image.png'" }),
    });

    await expect(invokePreparePathInput(service)).resolves.toEqual({ text: "'/tmp/image.png'" });
  });

  test("returns a typed confirmation response only for blocking terminal work", async () => {
    const service = createService({
      close: () =>
        Effect.fail(
          new TerminalServiceError({
            code: "confirmation_required",
            operation: "close",
            message: "The terminal has running child processes.",
            terminalId: "terminal-1",
          }),
        ),
    });

    await expect(invokeClose(service)).resolves.toEqual({
      closed: false,
      confirmationRequired: true,
    });
  });

  test("propagates close failures that are not confirmation requests", async () => {
    const service = createService({
      close: () =>
        Effect.fail(
          new TerminalServiceError({
            code: "close_failed",
            operation: "close",
            message: "Unable to inspect terminal child processes.",
            terminalId: "terminal-1",
          }),
        ),
    });

    await expect(invokeClose(service)).rejects.toThrow(
      "Unable to inspect terminal child processes.",
    );
  });
});
