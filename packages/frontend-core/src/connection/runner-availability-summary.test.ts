import { expect, test } from "bun:test";
import type { RunnerSummary } from "@openducktor/contracts";
import { testRunnersList } from "../test-support/runner-fixture";
import { runnerAvailabilitySummary, runnerUnavailable } from "./runner-selection";

const summarize = (...statuses: RunnerSummary["status"][]) =>
  runnerAvailabilitySummary(
    statuses.map((status) => ({ ...testRunnersList().runners[0]!, status })),
  );

test("a revoked runner does not count as an outage", () => {
  expect(summarize()).toBeNull();
  expect(summarize("online", "revoked")).toEqual({ indicator: "online", label: "1 online" });
  expect(summarize("online", "offline", "revoked")).toEqual({
    indicator: "offline",
    label: "1 of 2 online",
  });
  expect(summarize("revoked")).toEqual({ indicator: "revoked", label: "No active runners" });
});

test("an offline runner names the cause of its stopped recovery", () => {
  const runner = { ...testRunnersList().runners[0]!, status: "offline" as const };
  expect(runnerUnavailable(runner)).toContain("Reconnect");
  const reason = "Cannot replay missing session fact 85. Restore the runner journal.";
  expect(runnerUnavailable({ ...runner, reason })).toBe(`Runner offline. ${reason}`);
});
