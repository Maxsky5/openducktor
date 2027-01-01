import { runnersForDisplay } from "@openducktor/core";
import { currentRunnerResult } from "../runners/observe-online-runner";
import {
  jsonValuesEqual,
  type AggregateUsageReport,
  type UsageReportReadInput,
  type UsageReport,
  type RunnerSummary,
} from "@openducktor/contracts";
import {
  RUNNER_USAGE_ALL_TIME,
  RUNNER_USAGE_HISTORIES,
  RUNNER_USAGE_WINDOW,
} from "@openducktor/contracts/runner-link";
import { Clock, Deferred, Effect, Result } from "effect";
import { aggregateUsage } from "../../domain/usage/aggregate-usage";
import {
  createUsageCalendar,
  usageReadRange,
  usageReportPeriods,
  type UsageDate,
} from "../../domain/usage/usage-calendar";
import { sharedUsageProjectKeys } from "../../domain/usage/usage-projects";
import { USAGE_RUNTIME_NAMES, usageStableId } from "../../domain/usage/usage-report";
import { HostValidationError, errorMessage } from "../../effect/host-errors";
import type { RunnerConnection, RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { SettingsConfigError } from "../../ports/settings-config-port";

export type ServerUsageDependencies = {
  registry: RunnerRegistryPort;
  /** The workspaces of the server. Each one is the same project on every runner. */
  workspaceIds: () => Effect.Effect<readonly string[], SettingsConfigError>;
};

/** A frame of reference shared by all contributing machines, even across a midnight boundary. */
export const readServerUsage = (
  { registry, workspaceIds }: ServerUsageDependencies,
  input: UsageReportReadInput,
) =>
  Effect.gen(function* () {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = createUsageCalendar(timeZone).dateOf(yield* Clock.currentTimeMillis);
    const { start, end } = usageReadRange(input.range, today);
    const { runners } = runnersForDisplay(yield* registry.list());
    const registered = runners.filter((row) => row.status !== "revoked");
    const eligible = registered.filter(
      (row) =>
        (!input.targetRunnerId || row.runnerId === input.targetRunnerId) &&
        (!input.usageSourceId || input.usageSourceId.startsWith(row.runnerId + ":")),
    );
    if (input.targetRunnerId && !registered.some((row) => row.runnerId === input.targetRunnerId))
      return yield* new HostValidationError({
        field: "targetRunnerId",
        message: "This runner is not registered. Select another runner.",
      });
    if (input.usageSourceId && !eligible.length)
      return yield* new HostValidationError({
        field: "usageSourceId",
        message: "Select a usage source on a registered runner.",
      });
    const targets = yield* usageTargets(
      registry,
      eligible,
      input.runtime,
      start === null ? RUNNER_USAGE_ALL_TIME : RUNNER_USAGE_WINDOW,
    );
    /** With a null `from`, the runner starts at its earliest activity. */
    const read = (target: UsageTarget, from: UsageDate | null, refresh?: boolean) =>
      Effect.gen(function* () {
        const { connection, excludeSourceIds } = target;
        const { runnerId } = connection.authority;
        const report = yield* connection.link.runner
          .invoke("usage.read", {
            runtime: input.runtime,
            usageSourceId: input.usageSourceId?.slice(runnerId.length + 1),
            refresh,
            ...(excludeSourceIds.length > 0 && { excludeSourceIds }),
            range: { start: from, end },
            timeZone,
            ...(from !== null && { granularity: periodsFrom(from, end).granularity }),
          })
          .pipe(currentRunnerResult(registry, connection, "read"));
        const { range, granularity } = report;
        const periods = report.periods.map((period) => ({ start: period.start, end: period.end }));
        if (
          report.timeZone !== timeZone ||
          !jsonValuesEqual({ range, granularity, periods }, periodsFrom(from ?? range.start, end))
        )
          return yield* new HostValidationError({
            field: "range",
            message: "The runner returned a different usage period. Update the runner.",
          });
        return { target, report };
      });
    const outcomes = yield* collectReads(
      targets.map((target) =>
        Effect.fromResult(target).pipe(
          Effect.flatMap((ready) => read(ready, start, input.refresh)),
          Effect.result,
        ),
      ),
      // A report without activity says nothing yet while another runner can have some.
      input.readyRunners
        ? (row) => Result.isSuccess(row) && row.success.report.totals.sessions > 0
        : null,
    );
    const reads = outcomes.flatMap((row, index) => (row ? [{ owner: eligible[index]!, row }] : []));
    const pending = eligible
      .filter((_, index) => !outcomes[index])
      .map(({ runnerId, displayName }) => ({ runnerId, displayName }));
    // All time starts at the earliest activity of all runners. A runner that started later reads
    // again from that date. It checked its sources a moment ago, so it answers from its index.
    const first = reads
      .flatMap(({ row }) => (Result.isSuccess(row) ? [row.success.report.range.start] : []))
      .sort()[0];
    const results = yield* Effect.forEach(
      reads,
      ({ row }) =>
        Effect.fromResult(row).pipe(
          Effect.flatMap(({ target, report }) =>
            first === undefined || report.range.start === first
              ? Effect.succeed(report)
              : Effect.map(read(target, first), (aligned) => aligned.report),
          ),
          Effect.result,
        ),
      { concurrency: 4 },
    );
    const missing: AggregateUsageReport["missing"] = [];
    const contributors: { owner: RunnerSummary; report: UsageReport }[] = [];
    for (const [index, result] of results.entries()) {
      const { owner } = reads[index]!;
      if (result._tag === "Success") contributors.push({ owner, report: result.success });
      else
        missing.push({
          runnerId: owner.runnerId,
          displayName: owner.displayName,
          status: owner.status,
          message: errorMessage(result.failure),
        });
    }
    const unknownRuntime =
      contributors.length > 0 &&
      missing.length === 0 &&
      contributors.every(({ report }) => report.coverage.length === 0);
    if (input.runtime && unknownRuntime)
      return yield* new HostValidationError({
        field: "runtime",
        message: `${USAGE_RUNTIME_NAMES[input.runtime]} is disabled or not configured. Enable and configure it in Settings, or select another runtime.`,
      });
    const shared = sharedUsageProjectKeys(yield* workspaceIds());
    return aggregateUsage(contributors, missing, {
      pending,
      showRunner: eligible.length > 1,
      sharedProjectIds: new Set(shared.map(usageStableId)),
    });
  });

/** A read with `readyRunners` gives every runner this long, so most reports come in one piece. */
const READY_WAIT_MS = 1_000;

/**
 * Runs the reads at once. With `isReady`, it ends after `READY_WAIT_MS` when a ready result is
 * there by then, or else with the first ready one. The reads that still run stop, and have no
 * result. A stopped runner keeps what it indexed, so its next read goes on from there.
 */
const collectReads = <A>(
  reads: readonly Effect.Effect<A>[],
  isReady: ((result: A) => boolean) | null,
) =>
  Effect.gen(function* () {
    const results = reads.map((): A | undefined => undefined);
    const ready = yield* Deferred.make<void>();
    const all = Effect.forEach(
      reads,
      (read, index) =>
        Effect.flatMap(read, (result) => {
          results[index] = result;
          return isReady?.(result) ? Deferred.succeed(ready, undefined) : Effect.void;
        }),
      // One slow runner must not hold up the start of another.
      { concurrency: "unbounded", discard: true },
    );
    yield* isReady
      ? Effect.raceFirst(all, Effect.andThen(Effect.sleep(READY_WAIT_MS), Deferred.await(ready)))
      : all;
    return results;
  });

/** The dates, granularity, and periods that each contributing report must have. */
const periodsFrom = (start: UsageDate, end: UsageDate) =>
  usageReportPeriods({ start, end }, {}, []);

type UsageTarget = {
  connection: RunnerConnection;
  excludeSourceIds: string[];
};

/** A source ID identifies a path within a runner. Only equal history keys across runners overlap. */
const usageTargets = (
  registry: RunnerRegistryPort,
  eligible: RunnerSummary[],
  runtime: UsageReportReadInput["runtime"],
  capability: string,
) =>
  Effect.gen(function* () {
    const compare = eligible.filter((row) => row.status === "online").length > 1;
    const plans = yield* Effect.forEach(
      eligible,
      ({ runnerId }) =>
        Effect.result(
          Effect.gen(function* () {
            const connection = yield* registry.resolve({ runnerId }, capability);
            const histories =
              compare && connection.capabilities.includes(RUNNER_USAGE_HISTORIES)
                ? yield* connection.link.runner
                    .invoke("usage.histories", { runtime })
                    .pipe(currentRunnerResult(registry, connection, "read"))
                : [];
            return { connection, histories };
          }),
        ),
      { concurrency: 4 },
    );
    const seen = new Set<string>();
    return plans.map((plan) =>
      Result.map(plan, ({ connection, histories }): UsageTarget => {
        const excludeSourceIds = [];
        for (const { id, key } of histories) {
          if (seen.has(key)) excludeSourceIds.push(id);
          else seen.add(key);
        }
        return { connection, excludeSourceIds };
      }),
    );
  });
