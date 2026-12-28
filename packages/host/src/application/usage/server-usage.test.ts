import { expect, test } from "bun:test";
import {
  RUNNER_USAGE_HISTORIES,
  RUNNER_USAGE_WINDOW,
  type RunnerOperationInput,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { emptyUsageReport } from "../../domain/usage/usage-report";
import { EMPTY_USAGE_SUMS, usageFigure } from "../../domain/usage/usage-figure";
import type { RunnerPort } from "../../ports/runner-port";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { readServerUsage } from "./server-usage";

test("two runners share one history but keep separate histories with equal paths on other machines", async () => {
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const runners = createTestRunnerRegistry(
    ids.map((runnerId) => ({ runnerId, workspaceId: "repo" })),
  );
  const histories = ["same-machine", "same-machine", "other-machine"];
  const reads: string[] = [];
  for (const [index, runnerId] of ids.entries()) {
    const current = Effect.runSync(runners.registry.resolve({ runnerId }));
    const invoke = (name: string, input: RunnerOperationInput<"usage.read">) => {
      if (name === "usage.histories")
        return Effect.succeed([{ id: "codex", key: histories[index] }]);
      if (name !== "usage.read") throw new Error(name);
      reads.push(runnerId);
      const report = emptyUsageReport({
        timeZone: input.timeZone,
        readRange: input.range,
        nowMs: Date.now(),
      });
      if (!input.excludeSourceIds?.includes("codex"))
        report.totals = usageFigure(
          { ...EMPTY_USAGE_SUMS, input: 100, sessions: 1, costUsd: 1 },
          true,
        );
      return Effect.succeed(report);
    };
    const connection = {
      ...current,
      capabilities: [RUNNER_USAGE_WINDOW, RUNNER_USAGE_HISTORIES],
      // SAFETY: this test runner handles only the two Usage operations above.
      link: {
        ...current.link,
        runner: { ...current.link.runner, invoke: invoke as RunnerPort["invoke"] },
      },
    };
    Effect.runSync(runners.attach(connection, { appVersion: "1", platform: "linux" }));
    Effect.runSync(runners.setStatus(connection, "online"));
  }
  const input = { runtime: null, range: { kind: "last_30_days" as const } };
  const result = await Effect.runPromise(readServerUsage(runners.registry, input));
  expect(result.missing).toEqual([]);
  expect(result.report?.totals).toMatchObject({
    sessions: 2,
    tokens: { processed: 200 },
    cost: { usd: 2 },
  });
  expect(reads.toSorted()).toEqual(ids.toSorted());
  const single = await Effect.runPromise(
    readServerUsage(runners.registry, { ...input, usageSourceId: ids[1] + ":codex" }),
  );
  expect(single.report?.totals.sessions).toBe(1);
  runners.close();
});
