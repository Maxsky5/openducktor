import { invokeHostCommand } from "../../../test-support/invoke-host-command";
import { afterEach, describe, expect, test } from "bun:test";
import type { HostCommandInputRecord } from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { TerminalServiceError } from "../../../application/terminals/terminal-service-error";
import { HostValidationError } from "../../../effect/host-errors";
import { hostErrorResponse } from "../../router/host-invoke-failure";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  unservedRunnerOperations,
  ignoreSessionFacts,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import {
  createEffectHostCommandRouter,
  type CreateHostCommandRouterInput,
} from "../../router/host-command-router";
import { createRunnerCommandRunner } from "../runner/runner-command-runner";
import { createRunnerCommandRelay } from "./runner-command-relay";
import { createSystemPlatformCommandHandlers } from "../../commands/system-platform-command-handlers";

type Handlers = CreateHostCommandRouterInput["handlers"];

const links: TestRunnerLink[] = [];
afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

/** An embedded link to a runner with `runnerHandlers`. */
const openLink = async (runnerHandlers: Handlers) => {
  const runner = createRunnerCommandRunner({ runnerId: TEST_RUNNER_ID, handlers: runnerHandlers });
  const link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({ operations: unservedRunnerOperations(), ...runner }),
    serverSide: () => ({
      requests: unservedServerRequests(),
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: ignoreSessionFacts,
    }),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  links.push(link);
  return link;
};

/** A server router that relays the commands to a runner with `runnerHandlers`. */
const openRelay = async (runnerHandlers: Handlers) => {
  const link = await openLink(runnerHandlers);
  return createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link.serverEnd, [
      "system_get_platform",
      "terminal_list",
      "usage_report_read",
    ]),
  });
};

const closedTerminalError = new TerminalServiceError({
  code: "terminal_not_found",
  operation: "list",
  message: "The terminal list is not available.",
  closedTerminalIds: ["terminal-1"],
});

describe("runner command relay", () => {
  test("returns the result of the runner", async () => {
    const server = await openRelay(createSystemPlatformCommandHandlers(() => "linux"));

    const platform = await Effect.runPromise(
      invokeHostCommand(server, "system_get_platform", { runnerId: TEST_RUNNER_ID }),
    );

    expect(platform).toBe("linux");
  });

  test("gives the client the error response of the runner unchanged", async () => {
    const handlers: Handlers = {
      ...createSystemPlatformCommandHandlers(() => "freebsd"),
      terminal_list: () => Effect.fail(closedTerminalError),
    };
    const server = await openRelay(handlers);
    const direct = createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, handlers });

    for (const [command, args] of [
      ["system_get_platform", { runnerId: TEST_RUNNER_ID }],
      ["terminal_list", { runnerId: TEST_RUNNER_ID, filter: { kind: "all" } }],
    ] as const) {
      const relayed = await Effect.runPromise(Effect.flip(server.dispatch(command, args)));
      const local = await Effect.runPromise(Effect.flip(direct.dispatch(command, args)));

      // The server keeps the runner failure, so the client gets the response of the runner.
      expect(relayed).toMatchObject({
        _tag: "HostOperationError",
        cause: { _tag: "RunnerOperationError" },
      });
      expect(hostErrorResponse(relayed)).toEqual(hostErrorResponse(local));
    }
  });

  test("stops a runner read when the server cancels it", async () => {
    const started = Deferred.makeUnsafe<void>();
    const interrupted = Deferred.makeUnsafe<void>();
    const server = await openRelay({
      usage_report_read: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
    });
    const controller = new AbortController();

    const read = Effect.runPromise(
      invokeHostCommand(server, "usage_report_read", {
        runnerId: TEST_RUNNER_ID,
        range: { kind: "all_time" },
        runtime: null,
      }),
      {
        signal: controller.signal,
      },
    );
    await Effect.runPromise(Deferred.await(started));
    controller.abort();

    await expect(read).rejects.toThrow();
    await Effect.runPromise(Deferred.await(interrupted));
  });

  test("refuses a command without a runnerId before it reaches the runner", async () => {
    const server = await openRelay(
      createSystemPlatformCommandHandlers(() => {
        throw new Error("The runner must not run the command.");
      }),
    );

    const failure = await Effect.runPromise(
      Effect.flip(server.dispatch("system_get_platform", {})),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toContain("runnerId");
  });

  test("a runner skips a field of a newer server and still checks the known fields", async () => {
    const link = await openLink({
      ...createSystemPlatformCommandHandlers(() => "linux"),
      usage_report_read: () => Effect.die(new Error("The runner must not run the command.")),
    });
    const relay = (command: string, args: HostCommandInputRecord) =>
      Effect.runPromise(Effect.result(link.serverEnd.relayCommand(command, args)));

    const extraField = await relay("system_get_platform", {
      runnerId: TEST_RUNNER_ID,
      newerField: true,
    });
    const wrongField = await relay("usage_report_read", {
      runnerId: TEST_RUNNER_ID,
      range: { kind: "last_7_days" },
      runtime: null,
      usageSourceId: 42,
    });
    const newerValue = await relay("usage_report_read", {
      runnerId: TEST_RUNNER_ID,
      range: { kind: "last_7_days" },
      runtime: "newer-runtime",
    });

    expect(extraField._tag === "Success" && extraField.success).toBe("linux");
    expect(wrongField._tag === "Failure" && wrongField.failure.message).toContain(
      "The runner link sent invalid input for usage_report_read",
    );
    expect(newerValue._tag === "Failure" && newerValue.failure.message).toBe(
      "The runner link sent input for usage_report_read with a value that this OpenDucktor version does not know. Update the server and the runner to the same OpenDucktor version.",
    );
  });

  test("the server refuses a client field that its contract does not know", async () => {
    const server = await openRelay(
      createSystemPlatformCommandHandlers(() => {
        throw new Error("The runner must not run the command.");
      }),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        server.dispatch("system_get_platform", { runnerId: TEST_RUNNER_ID, newerField: true }),
      ),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toContain('Unrecognized key: "newerField"');
  });
});
