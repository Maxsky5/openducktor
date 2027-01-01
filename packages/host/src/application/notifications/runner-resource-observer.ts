import {
  type MachineAlert,
  type MachineResources,
  type NotificationOccurrence,
  RUNNER_RESOURCES_CAPABILITY,
} from "@openducktor/contracts";
import {
  type DisplayRunner,
  machineAlertKey,
  machineAlertMessage,
  runnersForDisplay,
} from "@openducktor/core";
import { Effect, Fiber, Option } from "effect";
import { errorMessage, type HostError } from "../../effect/host-errors";
import {
  type RunnerConnection,
  type RunnerRegistryPort,
  withRunner,
} from "../../ports/runner-registry-port";
import { isRunnerUnavailable } from "../runners/runner-failure";
import type { NotificationStream } from "./notification-stream";
import type { NotificationWorkspace } from "./workspace-notification-observer";

const READ_INTERVAL_MS = 10_000;
/** A computer that sleeps stays online for up to 45 seconds, and its read must not delay the others. */
const READ_LIMIT_MS = 5_000;

/** The alerts of the last good read of one runner connection. */
type Baseline = { connection: RunnerConnection; alerts: ReadonlySet<string> };

/** What the observer reads from the selected runner. */
export type RunnerMachineReads = {
  resources: (runnerId: string) => Effect.Effect<MachineResources, HostError>;
  /** The workspaces whose checkout the runner reports now. */
  checkouts: () => Effect.Effect<ReadonlySet<string>, HostError>;
};

const TITLES = { memory: "Low memory", disk: "Low disk space" } satisfies Record<
  MachineAlert["kind"],
  string
>;

const LIST_SCOPE = "runner-resources";
const scopeOf = (runnerId: string) => `${LIST_SCOPE}:${runnerId}`;

const episodeOf = (alert: MachineAlert) => `${machineAlertKey(alert)}:${alert.startedAtMs}`;

/**
 * Sends **Runner low on memory or disk** when a problem starts on a machine with a checkout of an
 * open workspace. It reads the machines only while a client reads the notification stream. The
 * first good read of a connection sends nothing, because its problems were already there.
 */
export const createRunnerResourceObserver = ({
  registry,
  stream,
  machines,
  openWorkspaces,
  select,
}: {
  registry: Pick<RunnerRegistryPort, "list" | "listBindings" | "resolve" | "isCurrent">;
  stream: Pick<NotificationStream, "hasSubscribers" | "publishHealth">;
  machines: RunnerMachineReads;
  /** The open workspaces in the order of the workspace rail. */
  openWorkspaces: () => readonly NotificationWorkspace[];
  select: (occurrence: NotificationOccurrence) => Effect.Effect<unknown, HostError>;
}) => {
  const baselines = new Map<string, Baseline>();
  const failedScopes = new Set<string>();
  let fiber: Fiber.Fiber<void> | null = null;

  const reportHealth = (scope: string, message: string | null) =>
    Effect.sync(() => {
      if (message === null ? !failedScopes.delete(scope) : failedScopes.has(scope)) return;
      if (message !== null) failedScopes.add(scope);
      stream.publishHealth({
        scope,
        source: "initialization",
        message: message && message.slice(0, 1000),
      });
    });

  const occurrenceOf = (
    { runnerId, displayName }: DisplayRunner,
    { workspaceId, workspaceName }: NotificationWorkspace,
    alert: MachineAlert,
  ): NotificationOccurrence => ({
    occurrenceId: `runner.resources_low:${runnerId}:${episodeOf(alert)}`,
    kind: "runner.resources_low",
    workspaceId,
    repositoryLabel: workspaceName,
    copy: { title: TITLES[alert.kind], body: machineAlertMessage(alert, displayName) },
    status: `${TITLES[alert.kind]}.`,
    navigationTarget: { type: "processes" },
  });

  /**
   * The first open workspace with a checkout on the runner. Without one, the Processes view does not
   * show the machine. A saved binding can outlive its checkout, so both must exist.
   */
  const workspaceOf = (runnerId: string) =>
    Effect.gen(function* () {
      const bindings = yield* registry.listBindings({ runnerId });
      const linked = new Set(bindings.map(({ workspaceId }) => workspaceId));
      const checkouts = yield* machines.checkouts();
      return openWorkspaces().find(
        ({ workspaceId }) => linked.has(workspaceId) && checkouts.has(workspaceId),
      );
    });

  const observe = (runner: DisplayRunner) =>
    Effect.gen(function* () {
      const { runnerId } = runner;
      const connection = yield* registry.resolve({ runnerId });
      const read = yield* withRunner(connection, machines.resources(runnerId)).pipe(
        Effect.timeoutOption(READ_LIMIT_MS),
      );
      if (Option.isNone(read) || !registry.isCurrent(connection)) return;
      const { alerts } = read.value;
      const baseline = baselines.get(runnerId);
      // A problem without a start time was there at the first good read of its source.
      const started =
        baseline?.connection === connection
          ? alerts.filter(
              (alert) => alert.startedAtMs !== null && !baseline.alerts.has(episodeOf(alert)),
            )
          : [];
      let workspace: NotificationWorkspace | undefined;
      if (started.length > 0) {
        const answer = yield* withRunner(connection, workspaceOf(runnerId)).pipe(
          Effect.timeoutOption(READ_LIMIT_MS),
        );
        // The baseline stays, so the next pass sends the notification.
        if (Option.isNone(answer)) return;
        workspace = answer.value;
      }
      baselines.set(runnerId, { connection, alerts: new Set(alerts.map(episodeOf)) });
      if (workspace)
        for (const alert of started) yield* select(occurrenceOf(runner, workspace, alert));
      yield* reportHealth(scopeOf(runnerId), null);
    });

  const observeSafely = (runner: DisplayRunner) => {
    const report = (cause: unknown) =>
      isRunnerUnavailable(cause, runner.runnerId)
        ? Effect.void
        : reportHealth(
            scopeOf(runner.runnerId),
            `OpenDucktor cannot watch the memory and the disks of ${runner.displayName}. ${errorMessage(cause)}`,
          );
    return observe(runner).pipe(Effect.catch(report), Effect.catchDefect(report));
  };

  const observeAll = Effect.suspend(() => {
    if (!stream.hasSubscribers()) {
      baselines.clear();
      return Effect.void;
    }
    return registry.list().pipe(
      Effect.flatMap((list) => {
        const online = runnersForDisplay(list).runners.filter(
          ({ status, capabilities }) =>
            status === "online" && capabilities.includes(RUNNER_RESOURCES_CAPABILITY),
        );
        // A runner that left cannot have a good read, so its failure ends here.
        const scopes = new Set(online.map(({ runnerId }) => scopeOf(runnerId)));
        const left = [...failedScopes].filter(
          (scope) => scope !== LIST_SCOPE && !scopes.has(scope),
        );
        return Effect.forEach(left, (scope) => reportHealth(scope, null)).pipe(
          Effect.andThen(
            Effect.forEach(online, observeSafely, { concurrency: "unbounded", discard: true }),
          ),
        );
      }),
      Effect.andThen(reportHealth(LIST_SCOPE, null)),
      Effect.catch((cause) =>
        reportHealth(
          LIST_SCOPE,
          `OpenDucktor cannot watch the memory and the disks of the runners. ${errorMessage(cause)}`,
        ),
      ),
    );
  });

  return {
    start: () =>
      Effect.gen(function* () {
        fiber = yield* Effect.forkDetach(
          Effect.forever(observeAll.pipe(Effect.andThen(Effect.sleep(READ_INTERVAL_MS)))),
        );
      }),
    dispose: () => Effect.suspend(() => (fiber ? Fiber.interrupt(fiber) : Effect.void)),
  };
};
