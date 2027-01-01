import { expect, test } from "bun:test";
import type { MachineAlert } from "@openducktor/contracts";
import { memoryAlertFixture } from "@openducktor/frontend-core/test-support/machine-resources-fixture";
import { isSeenProblem, nextSeenProblems } from "./resource-alerts";

const disk = (id: string, startedAtMs: number | null): MachineAlert => ({
  kind: "disk",
  disk: { id, name: id },
  startedAtMs,
  freeBytes: 1,
});
const seenIn = (alerts: MachineAlert[]) => nextSeenProblems(new Map(), alerts, true);

test("the open view shows each running problem, and a later one is new", () => {
  const seen = seenIn([memoryAlertFixture(1), disk("C:", 1)]);
  const alerts = [memoryAlertFixture(1), disk("C:", 1), disk("D:", 1)];
  const closed = nextSeenProblems(seen, alerts, false);
  expect(alerts.map((alert) => isSeenProblem(closed, alert))).toEqual([true, true, false]);
});

test.each([
  ["the same episode", 1, 1, true],
  ["a restarted runner with the same problem", 1, null, true],
  ["a problem that started again while the app was hidden", 1, 2, false],
  ["a problem that started again after one without a start time", null, 2, false],
])("%s", (_name, seenAt, startedAtMs, seen) => {
  const alert = memoryAlertFixture(startedAtMs);
  const closed = nextSeenProblems(seenIn([memoryAlertFixture(seenAt)]), [alert], false);
  expect(isSeenProblem(closed, alert)).toBe(seen);
});

test("a problem that ended is new when it comes back", () => {
  const alert = memoryAlertFixture(null);
  const ended = nextSeenProblems(seenIn([alert]), [], false);
  expect(isSeenProblem(nextSeenProblems(ended, [alert], false), alert)).toBe(false);
});
