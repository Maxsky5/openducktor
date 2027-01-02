import type { Routine, RoutineRun, RoutineToolView } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-fixture";

/** An active Routine of the workspace `repo` that runs every day. */
export const createRoutineFixture = ({
  settings,
  ...overrides
}: Partial<Omit<Routine, "settings">> & {
  settings?: Partial<Routine["settings"]>;
} = {}): Routine => ({
  id: "routine-1",
  workspaceId: "repo",
  settings: {
    name: "Morning review",
    prompt: "Review the changes of yesterday.",
    schedule: { kind: "daily", time: "08:00", timeZone: "Europe/Paris" },
    model: { runtimeKind: "claude", providerId: "claude", modelId: "haiku" },
    runnerId: TEST_RUNNER_ID,
    workLocation: "new_worktree",
    targetBranch: { remote: "origin", branch: "main" },
    customAgentRoleId: null,
    sessionsToKeep: 5,
    ...settings,
  },
  state: "active",
  scheduleText: "Every day at 08:00",
  nextRunAt: "2027-01-05T07:00:00.000Z",
  waiting: null,
  lastRun: null,
  cleanupFailure: null,
  ...overrides,
});

export const createRoutineRunFixture = (overrides: Partial<RoutineRun> = {}): RoutineRun => ({
  id: "run-1",
  routineId: "routine-1",
  trigger: "schedule",
  at: "2027-01-04T07:00:00.000Z",
  dueAt: "2027-01-04T07:00:00.000Z",
  startedAt: "2027-01-04T07:00:01.000Z",
  result: "started",
  reason: null,
  session: { id: "session-1", archived: false },
  blockingSession: null,
  ...overrides,
});

/** The JSON of a Routine in the result of a Routine tool. */
export const createRoutineToolViewFixture = (overrides: Partial<RoutineToolView> = {}) => ({
  routineId: "routine-1",
  workspaceId: "repo",
  name: "Morning review",
  state: "active",
  prompt: "Review the changes of yesterday.",
  schedule: "0 8 * * * Europe/Paris",
  timeZone: "Europe/Paris",
  scheduleText: "Every day at 08:00",
  nextRunAt: "2027-01-05T08:00:00.000+01:00",
  model: { runtimeKind: "claude", providerId: "claude", modelId: "haiku", effort: "high" },
  runner: "Desk Mac",
  currentCheckout: false,
  targetBranch: { remote: "origin", branch: "main" },
  ...overrides,
});
