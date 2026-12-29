import { afterEach, describe, expect, test } from "bun:test";
import type { RunnerStopReport } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { TerminalServiceError } from "../../../application/terminals/terminal-service-error";
import { HostOperationError, type HostOperationErrorAggregate } from "../../../effect/host-errors";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  unservedRunnerOperations,
  ignoreSessionFacts,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import { createNodeHostRouterLifecycle } from "./node-host-router-lifecycle";
import { createRemoteRunnerLifecycle } from "../../../adapters/runner-link/server-side/remote-runner-lifecycle";
import { type HostLifecycleLogger, reportShutdownSteps } from "../../host-lifecycle";

type RunnerStopPhase = "quiesce" | "stop" | "close";

const links: TestRunnerLink[] = [];

// The lifecycle tests start no runner service.
const noStart = () => Effect.die(new Error("The test starts no runner service."));
afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const terminalFailure = () =>
  new TerminalServiceError({
    code: "spawn_failed",
    operation: "dispose",
    message: "Terminal terminal-1 did not stop.",
  });

/** A lifecycle log that records each line in `logs`. */
const recordingLogger = (logs: string[]): HostLifecycleLogger => ({
  info: (message) => Effect.sync(() => logs.push(message)),
  error: (message) => Effect.sync(() => logs.push(message)),
});

/**
 * A host lifecycle whose embedded runner stops one part for each stop phase, named
 * `runner_<phase>`, and records each stopped part in `order`.
 */
const createLifecycle = async (
  order: string[],
  logs: string[],
  {
    failParts = { stop: terminalFailure },
    runnerLogger = recordingLogger(logs),
    phaseFailures = {},
    shutdownWorkspaceImports = () => Effect.void,
    headless = false,
  }: {
    /** The runner phases whose part fails, with its error. */
    failParts?: Partial<Record<RunnerStopPhase, () => Error>>;
    runnerLogger?: HostLifecycleLogger;
    /** The runner phases whose runner link call fails, with their error. */
    phaseFailures?: Partial<Record<RunnerStopPhase, Error>>;
    shutdownWorkspaceImports?: () => Effect.Effect<void, HostOperationErrorAggregate>;
    headless?: boolean;
  } = {},
) => {
  let link: TestRunnerLink | null = null;
  const requireLink = () => {
    if (link === null) throw new Error("The link is not open.");
    return link;
  };
  const phase = (name: RunnerStopPhase) => (): Effect.Effect<RunnerStopReport, Error> => {
    const failure = phaseFailures[name];
    if (failure) return Effect.fail(failure);
    const part = `runner_${name}`;
    const run = () =>
      Effect.sync(() => order.push(part)).pipe(
        Effect.andThen(failParts[name] ? Effect.fail(failParts[name]()) : Effect.void),
      );
    return reportShutdownSteps([{ label: part, run }], runnerLogger).pipe(
      Effect.map(({ failedSteps, loggingFailure }) => ({
        failedSteps,
        loggingFailure: loggingFailure?.message ?? null,
      })),
    );
  };
  link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({
      operations: {
        ...unservedRunnerOperations(),
        "lifecycle.start": noStart,
        "lifecycle.quiesce": phase("quiesce"),
        "lifecycle.stop": phase("stop"),
        "lifecycle.close": phase("close"),
        "journal.readCursor": () =>
          Effect.map(requireLink().runnerEnd.journal.lastCursor(), (cursor) => ({ cursor })),
        "journal.seal": () =>
          Effect.map(requireLink().runnerEnd.journal.seal(), (lastCursor) => ({ lastCursor })),
      },
      invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
    }),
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
  const autopilot = {
    initialize: () => Effect.void,
    dispose: () => Effect.sync(() => void order.push("autopilot")),
  };
  return createNodeHostRouterLifecycle({
    assets: {
      taskStoreConnectionShutdownStep: {
        label: "host database connection",
        run: () => Effect.sync(() => order.push("task_store")),
      },
    },
    initializeAdmission: () => Effect.void,
    shutdownWorkspaceImports,
    shutdownWorkspaceSessionPersistence: () => Effect.void,
    drainSessionFacts: () => Effect.sync(() => order.push("session_fact_journal")),
    shutdownSubagents: () => Effect.sync(() => void order.push("subagents")),
    shutdownSessionLaunches: () => Effect.sync(() => void order.push("session_launches")),
    shutdownMessageDeliveries: () => Effect.sync(() => void order.push("message_deliveries")),
    initializeMessageQueues: () => Effect.void,
    unsubscribeImportCatalogs: undefined,
    notifications: {
      initialize: () => Effect.void,
      dispose: () => Effect.sync(() => order.push("server_notifications")),
    },
    sessionSnoozes: {
      initialize: () => Effect.void,
      dispose: () => Effect.sync(() => void order.push("session_snoozes")),
    },
    autopilot,
    workspaceProviderSetup: { shutdown: () => Effect.void },
    runner: headless ? null : createRemoteRunnerLifecycle(link.serverEnd.runner),
    lifecycleLogger: recordingLogger(logs),
    startupSweep: () => Effect.void,
    taskAssetStagingService: {
      shutdownCleanup: () => Effect.sync(() => order.push("task_assets")),
    },
    taskSyncService: null,
    mergeDetection: { shutdown: () => Effect.void },
  });
};

const STOP_ORDER = [
  // Autopilot stops before the runner work that its attempts start.
  "autopilot",
  // The runner stops the work that gives results to the server in one phase.
  "runner_quiesce",
  // The snoozes stop before the notifications that their timed wakes send.
  "session_snoozes",
  "server_notifications",
  // The session launches stop before the runtimes that they use.
  "subagents",
  "session_launches",
  "message_deliveries",
  "runner_stop",
  "task_assets",
  // The facts of the stopped runtimes are saved before the task store closes.
  "session_fact_journal",
  "task_store",
  // The runner store closes after the task store.
  "runner_close",
];

describe("host router lifecycle", () => {
  test("runs every runner stop phase and drains the session facts before the task store closes", async () => {
    const order: string[] = [];
    const logs: string[] = [];
    const lifecycle = await createLifecycle(order, logs);

    const failure = await Effect.runPromise(Effect.flip(lifecycle.dispose()));

    expect(order).toEqual(STOP_ORDER);
    // The typed terminal error of the runner reaches the shutdown report.
    expect(logs).toContain("Failed to stop runner_stop: Terminal terminal-1 did not stop.");
    expect(failure.message).toBe("runner_stop: Terminal terminal-1 did not stop.");
  });

  test("a headless server saves its pending records before the task store closes", async () => {
    const order: string[] = [];
    const lifecycle = await createLifecycle(order, [], { headless: true });
    await Effect.runPromise(lifecycle.dispose());
    expect(order).toEqual(STOP_ORDER.filter((step) => !step.startsWith("runner_")));
  });

  test("reports each failed runner part and server step in stop order and stops every later step", async () => {
    const order: string[] = [];
    const logs: string[] = [];
    const lifecycle = await createLifecycle(order, logs, {
      failParts: {
        quiesce: () => new Error("Auto-resume did not stop."),
        stop: terminalFailure,
        close: () => new Error("The runner store did not close."),
      },
      shutdownWorkspaceImports: () =>
        Effect.fail(
          new HostOperationError({
            operation: "imports.shutdown",
            message: "An import did not stop.",
          }),
        ),
    });

    const failure = await Effect.runPromise(Effect.flip(lifecycle.dispose()));

    expect(order).toEqual(STOP_ORDER);
    expect(failure.message).toBe(
      [
        "runner_quiesce: Auto-resume did not stop.",
        "workspace session imports: An import did not stop.",
        "runner_stop: Terminal terminal-1 did not stop.",
        "runner_close: The runner store did not close.",
      ].join("\n"),
    );
    expect(logs.slice(0, 5)).toEqual([
      "Shutting down OpenDucktor host services",
      "Stopping Autopilot...",
      "Stopped Autopilot",
      "Stopping runner_quiesce...",
      "Failed to stop runner_quiesce: Auto-resume did not stop.",
    ]);
    expect(logs).toContain("Failed to stop workspace session imports: An import did not stop.");
    expect(logs).toContain("Failed to stop runner_close: The runner store did not close.");
    expect(logs).not.toContain("OpenDucktor host services stopped");
  });

  test("adds the lifecycle logging failure of the runner to the shutdown report", async () => {
    const logs: string[] = [];
    const lifecycle = await createLifecycle([], logs, {
      runnerLogger: {
        ...recordingLogger(logs),
        info: (message) =>
          message === "Stopped runner_quiesce"
            ? Effect.fail(new Error("The log file is full."))
            : Effect.sync(() => void logs.push(message)),
      },
    });

    const failure = await Effect.runPromise(Effect.flip(lifecycle.dispose()));

    expect(failure.message).toBe(
      "runner_stop: Terminal terminal-1 did not stop.\nLifecycle logging: The log file is full.",
    );
  });

  test("reports a runner phase that the runner link cannot run and stops every later step", async () => {
    const order: string[] = [];
    const logs: string[] = [];
    const lifecycle = await createLifecycle(order, logs, {
      failParts: {},
      phaseFailures: { stop: new Error("The runner did not answer.") },
    });

    const failure = await Effect.runPromise(Effect.flip(lifecycle.dispose()));

    expect(failure.message).toBe("runner services: The runner did not answer.");
    expect(logs).toContain("Failed to stop runner services: The runner did not answer.");
    expect(order).toEqual(STOP_ORDER.filter((step) => step !== "runner_stop"));
  });
});
