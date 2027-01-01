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
import { Clock, Effect, Result } from "effect";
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
    const reads = yield* Effect.forEach(
      targets,
      (target) =>
        Effect.fromResult(target).pipe(
          Effect.flatMap((ready) => read(ready, start, input.refresh)),
          Effect.result,
        ),
      { concurrency: 4 },
    );
    // All time starts at the earliest activity of all runners. A runner that started later reads
    // again from that date. It checked its sources a moment ago, so it answers from its index.
    const first = reads
      .flatMap((row) => (Result.isSuccess(row) ? [row.success.report.range.start] : []))
      .sort()[0];
    const results = yield* Effect.forEach(
      reads,
      (row) =>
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
      const owner = eligible[index]!;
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
      showRunner: eligible.length > 1,
      sharedProjectIds: new Set(shared.map(usageStableId)),
    });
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
