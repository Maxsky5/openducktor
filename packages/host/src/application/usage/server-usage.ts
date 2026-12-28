import { runnersForDisplay } from "@openducktor/core";
import { currentRunnerResult } from "../runners/observe-online-runner";
import {
  USAGE_FIRST_DATE,
  type AggregateUsageReport,
  type UsageReportReadInput,
  type UsageReport,
  type RunnerSummary,
} from "@openducktor/contracts";
import { RUNNER_USAGE_WINDOW, RUNNER_USAGE_HISTORIES } from "@openducktor/contracts/runner-link";
import { Clock, Effect, Result } from "effect";
import { aggregateUsage } from "../../domain/usage/aggregate-usage";
import {
  createUsageCalendar,
  usageReadRange,
  usageGranularity,
  usagePeriods,
} from "../../domain/usage/usage-calendar";
import { HostValidationError, errorMessage } from "../../effect/host-errors";
import type { RunnerConnection, RunnerRegistryPort } from "../../ports/runner-registry-port";

/** A frame of reference shared by all contributing machines, even across a midnight boundary. */
export const readServerUsage = (registry: RunnerRegistryPort, input: UsageReportReadInput) =>
  Effect.gen(function* () {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = createUsageCalendar(timeZone).dateOf(yield* Clock.currentTimeMillis);
    const { start, end } = usageReadRange(input.range, today);
    const range = { start: start ?? USAGE_FIRST_DATE, end };
    const granularity = usageGranularity(range.start, end);
    const periods = usagePeriods(range.start, end, granularity);
    const { runners } = runnersForDisplay(yield* registry.list());
    const eligible = runners.filter(
      (row) =>
        row.status !== "revoked" &&
        (!input.usageSourceId || input.usageSourceId.startsWith(row.runnerId + ":")),
    );
    if (input.usageSourceId && !eligible.length)
      return yield* new HostValidationError({
        field: "usageSourceId",
        message: "Select a usage source on a registered runner.",
      });
    const targets = yield* usageTargets(registry, eligible, input.runtime);
    const read = ({ connection, excludeSourceIds }: UsageTarget) =>
      Effect.gen(function* () {
        const { runnerId } = connection.authority;
        const report = yield* connection.link.runner
          .invoke("usage.read", {
            ...input,
            ...(excludeSourceIds.length > 0 && { excludeSourceIds }),
            range,
            timeZone,
            granularity,
            usageSourceId: input.usageSourceId?.slice(runnerId.length + 1),
          })
          .pipe(currentRunnerResult(registry, connection, "read"));
        if (
          report.timeZone !== timeZone ||
          report.granularity !== granularity ||
          report.range.start !== range.start ||
          report.range.end !== end ||
          periods.length !== report.periods.length ||
          periods.some(
            (period, index) =>
              period.start !== report.periods[index]?.start ||
              period.end !== report.periods[index]?.end,
          )
        )
          return yield* new HostValidationError({
            field: "range",
            message: "The runner returned a different usage period. Update the runner.",
          });
        return report;
      });
    const results = yield* Effect.forEach(
      targets,
      (target) => Effect.fromResult(target).pipe(Effect.flatMap(read), Effect.result),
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
    return aggregateUsage(contributors, missing);
  });

type UsageTarget = {
  connection: RunnerConnection;
  excludeSourceIds: string[];
};

/** A source ID identifies a path within a runner. Only equal history keys across runners overlap. */
const usageTargets = (
  registry: RunnerRegistryPort,
  eligible: RunnerSummary[],
  runtime: UsageReportReadInput["runtime"],
) =>
  Effect.gen(function* () {
    const compare = eligible.filter((row) => row.status === "online").length > 1;
    const plans = yield* Effect.forEach(
      eligible,
      ({ runnerId }) =>
        Effect.result(
          Effect.gen(function* () {
            const connection = yield* registry.resolve({ runnerId }, RUNNER_USAGE_WINDOW);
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
