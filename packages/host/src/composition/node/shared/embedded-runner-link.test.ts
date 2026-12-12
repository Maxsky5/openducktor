import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  ignoreSessionFacts,
  unservedRunnerOperations,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";

const links: TestRunnerLink[] = [];
afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

/**
 * An embedded link that records the closed tab owners of its runner, and the process start checks
 * and the runtime kinds of the host events of its server with their batch boundaries.
 */
const openLink = async () => {
  const closedOwners: string[] = [];
  const reports: string[] = [];
  const hostEvents: string[] = [];
  const link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({
      operations: {
        ...unservedRunnerOperations(),
        "browser.closeOwnerTabs": ({ owner }) =>
          Effect.sync(() => {
            closedOwners.push(owner.kind);
            return { closed: false, closedCount: 0 };
          }),
      },
      invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
    }),
    serverSide: () => ({
      requests: {
        ...unservedServerRequests(),
        "admission.processStartCheck": ({ workspaceId }) =>
          Effect.sync(() => {
            reports.push(workspaceId);
          }),
      },
      onHostEvent: (envelope) => {
        if (
          envelope.channel === "openducktor://runtime-changed" &&
          "runtimeKinds" in envelope.payload
        )
          hostEvents.push(...envelope.payload.runtimeKinds);
      },
      onHostEventBatch: (boundary) => hostEvents.push(`batch ${boundary}`),
      applySessionFact: ignoreSessionFacts,
    }),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  links.push(link);
  return { link, closedOwners, reports, hostEvents };
};

const taskOwner = { kind: "task", workspaceId: "repo", taskId: "task-1" } as const;

/** The input of a newer end, with a field that this build does not know. */
const withNewerField = <Input extends object>(input: Input) => ({ ...input, addedLater: true });

describe("embedded runner link operation input", () => {
  test("the runner reads an operation input with a field of a newer server", async () => {
    const { link, closedOwners } = await openLink();

    await Effect.runPromise(
      link.serverEnd.runner.invoke("browser.closeOwnerTabs", withNewerField({ owner: taskOwner })),
    );

    expect(closedOwners).toEqual(["task"]);
  });

  test("the server reads a request input with a field of a newer runner", async () => {
    const { link, reports } = await openLink();

    await Effect.runPromise(
      link.runnerEnd.server.request(
        "admission.processStartCheck",
        withNewerField({ workspaceId: "workspace" }),
      ),
    );

    expect(reports).toEqual(["workspace"]);
  });

  test("an input with a wrong known field fails with the validation error", async () => {
    const { link } = await openLink();

    const failure = await Effect.runPromise(
      Effect.flip(
        link.serverEnd.relayCommand("browser.closeOwnerTabs", {
          owner: "task",
          addedLater: true,
        }),
      ),
    );

    expect(failure.message).toContain(
      "The runner link sent invalid input for browser.closeOwnerTabs:",
    );
  });

  test("an input with a value of a newer end fails and tells the user to update", async () => {
    const { link, closedOwners } = await openLink();

    const failure = await Effect.runPromise(
      Effect.flip(
        link.serverEnd.relayCommand("browser.closeOwnerTabs", {
          owner: { ...taskOwner, kind: "future_kind" },
        }),
      ),
    );

    expect(failure.message).toBe(
      "The runner link sent input for browser.closeOwnerTabs with a value that this OpenDucktor version does not know. Update the server and the runner to the same OpenDucktor version.",
    );
    expect(closedOwners).toEqual([]);
  });
});

describe("embedded runner link host event batches", () => {
  test("overlapping batches reach the server as one batch, which ends also after a failure", async () => {
    const { link, hostEvents } = await openLink();
    const { runnerEnd } = link;
    const publish = (runtimeKind: "opencode" | "codex" | "claude") =>
      Effect.sync(() =>
        runnerEnd.publishHostEvent({
          channel: "openducktor://runtime-changed",
          payload: { type: "runtime_impact_changed", runtimeKinds: [runtimeKind] },
        }),
      );

    const failure = await Effect.runPromise(
      Effect.flip(
        runnerEnd.batchHostEvents(
          publish("opencode").pipe(
            Effect.andThen(runnerEnd.batchHostEvents(publish("codex"))),
            Effect.andThen(Effect.fail("The publication failed.")),
          ),
        ),
      ),
    );
    await Effect.runPromise(publish("claude"));
    // The reply of a request comes after the frames that the runner sent before it.
    await Effect.runPromise(
      runnerEnd.server.request("admission.processStartCheck", { workspaceId: "workspace" }),
    );

    expect(failure).toBe("The publication failed.");
    expect(hostEvents).toEqual(["batch start", "opencode", "codex", "batch end", "claude"]);
  });
});
