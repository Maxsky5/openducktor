import { invokeHostCommand } from "../../../test-support/invoke-host-command";
import { afterEach, describe, expect, test } from "bun:test";
import type { HostCommandInputRecord } from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { tabSummary } from "../../../application/browser/test-support/browser-service-harness";
import { readRunnerFailure } from "../../../application/runners/runner-failure";
import { TerminalServiceError } from "../../../application/terminals/terminal-service-error";
import { LocalImageUnavailableError } from "../../../application/attachments/local-image-reader";
import { HostValidationError } from "../../../effect/host-errors";
import { hostErrorResponse } from "../../router/host-invoke-failure";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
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
  const link = await openTestRunnerLink({ runnerSide: () => runner });
  links.push(link);
  return link;
};

/** A server router that relays the commands to a runner with `runnerHandlers`. */
const openRelay = async (runnerHandlers: Handlers) => {
  const link = await openLink(runnerHandlers);
  return createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link.serverEnd, ["system_get_platform", "terminal_list"]),
  });
};

const closedTerminalError = new TerminalServiceError({
  code: "terminal_not_found",
  operation: "list",
  message: "The terminal list is not available.",
  closedTerminalIds: ["terminal-1"],
});

describe("runner command relay", () => {
  test("keeps an unavailable image typed on the host and sends only the message to the client", async () => {
    const failure = new LocalImageUnavailableError({ message: "The image no longer exists." });
    const link = await openLink({ local_image_read: () => Effect.fail(failure) });
    const relay = createRunnerCommandRelay(link.serverEnd, ["local_image_read"]);
    const error = await Effect.runPromise(
      Effect.flip(
        relay.local_image_read({
          runnerId: TEST_RUNNER_ID,
          path: "/shot.png",
        }),
      ),
    );
    expect(error).toBeInstanceOf(LocalImageUnavailableError);
    expect(hostErrorResponse(error)).toEqual({ message: failure.message });
  });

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
      system_get_platform: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
    });
    const controller = new AbortController();

    const read = Effect.runPromise(
      invokeHostCommand(server, "system_get_platform", {
        runnerId: TEST_RUNNER_ID,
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
      terminal_list: () => Effect.die(new Error("The runner must not run the command.")),
    });
    const relay = (command: string, args: HostCommandInputRecord) =>
      Effect.runPromise(Effect.result(link.serverEnd.relayCommand(command, args)));

    const extraField = await relay("system_get_platform", {
      runnerId: TEST_RUNNER_ID,
      newerField: true,
    });
    const wrongField = await relay("terminal_list", { runnerId: TEST_RUNNER_ID, filter: 42 });
    const newerValue = await relay("terminal_list", {
      runnerId: TEST_RUNNER_ID,
      filter: { kind: "newer-filter" },
    });
    expect(extraField._tag === "Success" && extraField.success).toBe("linux");
    expect(wrongField._tag === "Failure" && wrongField.failure.message).toContain(
      "The runner link sent invalid input for terminal_list",
    );
    expect(newerValue._tag === "Failure" && newerValue.failure.message).toBe(
      "The runner link sent input for terminal_list with a value that this OpenDucktor version does not know. Update the server and the runner to the same OpenDucktor version.",
    );
  });

  const ref = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "ws",
    runtimeKind: "codex" as const,
    workingDirectory: "/repo",
    externalSessionId: "external",
  };

  test("reads a relayed result from a newer runner without exposing extra fields", async () => {
    const relay = createRunnerCommandRelay(
      { relayCommand: () => Effect.succeed({ type: "missing", ref, newer: true }) },
      ["agent_session_live_read"],
    );
    const result = await Effect.runPromise(relay.agent_session_live_read(ref));
    expect(result).toEqual({ type: "missing", ref });
  });

  test("rejects a session, a browser tab or a restart impact of a different runner", async () => {
    const runnerId = crypto.randomUUID();
    const replies = {
      agent_session_live_read: { type: "missing", ref: { ...ref, runnerId } },
      browser_tabs_list: { tabs: [tabSummary({ runnerId })] },
      runtime_restart: {
        type: "impact_changed",
        impact: {
          confirmation: "changed",
          kinds: [],
          workspaces: [{ runnerId, workspaceId: "ws", workspaceName: null, sessions: [] }],
        },
      },
    };
    const relay = createRunnerCommandRelay(
      // SAFETY: the relay calls only the commands of `replies`, and each reply is JSON data.
      {
        relayCommand: (command) =>
          Effect.succeed(JSON.parse(JSON.stringify(replies[command as keyof typeof replies]))),
      },
      ["agent_session_live_read", "browser_tabs_list", "runtime_restart"],
    );
    const target = { runnerId: TEST_RUNNER_ID };
    for (const failure of [
      await Effect.runPromise(Effect.flip(relay.agent_session_live_read(ref))),
      await Effect.runPromise(Effect.flip(relay.browser_tabs_list(target))),
      await Effect.runPromise(
        Effect.flip(
          relay.runtime_restart({ ...target, runtimeKind: "codex", confirmation: "old" }),
        ),
      ),
    ])
      expect(readRunnerFailure(failure)?.kind).toBe("runner_mismatch");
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
