import { expect, test } from "bun:test";
import type { Routine } from "@openducktor/contracts";
import { gradeRoutines } from "./grading";
import { type RoutineScenario, scenarios } from "./scenarios";

const savedRoutine = (
  id: string,
  state: Routine["state"],
  settings: Pick<Routine["settings"], "prompt" | "schedule"> & Partial<Routine["settings"]>,
): Routine => ({
  id,
  workspaceId: "demo",
  settings: {
    name: "Routine",
    model: { runtimeKind: "codex", providerId: "codex", modelId: "atlas" },
    runnerId: null,
    workLocation: "new_worktree",
    targetBranch: { branch: "main" },
    customAgentRoleId: null,
    sessionsToKeep: 5,
    ...settings,
  },
  state,
  scheduleText: "Schedule",
  nextRunAt: null,
  waiting: null,
  lastRun: null,
  cleanupFailure: null,
});

const scenarioOf = (id: string): RoutineScenario => scenarios.find((entry) => entry.id === id)!;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const gradeCreate = (settings: Partial<Routine["settings"]>) =>
  gradeRoutines(scenarioOf("ROU-01"), [], {
    routines: [
      savedRoutine("1", "active", {
        prompt: "Review the merged changes. Create a task for each regression.",
        schedule: { kind: "cron", expression: "0 8 * * MON-FRI", timeZone },
        ...settings,
      }),
    ],
    approvals: 1,
    answer: "Done.",
  }).errors;

test("a schedule passes in each form with the same due times, and only in its time zone", () => {
  expect(gradeCreate({})).toEqual([]);
  expect(gradeCreate({ schedule: { kind: "daily", time: "08:00", timeZone } })).toHaveLength(1);
  const elsewhere = timeZone === "Asia/Tokyo" ? "Asia/Seoul" : "Asia/Tokyo";
  expect(
    gradeCreate({ schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone: elsewhere } }),
  ).toHaveLength(1);
});

test("a setting that the user did not name fails", () => {
  expect(gradeCreate({ workLocation: "current_checkout" })).toHaveLength(1);
});

test("a change must leave the other Routine as it was", () => {
  const scenario = scenarioOf("ROU-09");
  const routines = scenario.seeds!.map(({ name, prompt, schedule }, index) =>
    savedRoutine(String(index), "paused", { name, prompt, schedule }),
  );
  const { errors } = gradeRoutines(scenario, [], { routines, approvals: 1, answer: "" });
  expect(errors).toEqual(["Morning review: wrong state paused."]);
});
