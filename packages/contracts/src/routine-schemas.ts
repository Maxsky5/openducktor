import { z } from "zod";
import { type GitTargetBranch, gitTargetBranchSchema } from "./git-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { agentSessionModelSelectionSchema } from "./session-schemas";
import { withMaxUtf16Length } from "./string-schemas";
import { workspaceIdSchema } from "./workspace-id-schemas";
import {
  WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE,
  workspaceSessionAllowsTargetBranch,
} from "./workspace-session-command-schemas";
import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "./workspace-session-limits";

/** The days of a weekly schedule, in the order that the form shows. */
export const ROUTINE_WEEKDAY_VALUES = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export const routineWeekdaySchema = z.enum(ROUTINE_WEEKDAY_VALUES);
export type RoutineWeekday = z.infer<typeof routineWeekdaySchema>;

/** The history of one Routine shows at most this number of runs. */
export const ROUTINE_RUN_HISTORY_LIMIT = 100;
/** The newest runs that the history of all Routines shows. */
export const ROUTINE_HISTORY_LIMIT = 200;
export const ROUTINE_DEFAULT_SESSIONS_TO_KEEP = 5;
export const ROUTINE_MAX_SESSIONS_TO_KEEP = 100;

const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time from 00:00 through 23:59.");
const minuteSchema = z
  .number({ error: "Enter a minute from 0 through 59." })
  .int("Enter a minute from 0 through 59.")
  .min(0, "Enter a minute from 0 through 59.")
  .max(59, "Enter a minute from 0 through 59.");
const scheduleFields = {
  /** An IANA time zone. The times of the schedule are local times of this zone. */
  timeZone: z.string().trim().min(1, "Select a time zone."),
};

/**
 * When a Routine runs. The host alone calculates its due times and its text. Clients never parse a
 * cron expression.
 */
export const routineScheduleSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...scheduleFields,
    kind: z.literal("once"),
    /** A local date and time without an offset, such as `2027-01-05T22:00`. */
    localDateTime: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, "Enter a date and a time."),
  }),
  z.strictObject({ ...scheduleFields, kind: z.literal("hourly"), minute: minuteSchema }),
  z.strictObject({ ...scheduleFields, kind: z.literal("daily"), time: timeSchema }),
  z.strictObject({
    ...scheduleFields,
    kind: z.literal("weekly"),
    days: z
      .array(routineWeekdaySchema)
      .min(1, "Select at least one day.")
      .refine((days) => new Set(days).size === days.length, "Select each day once."),
    time: timeSchema,
  }),
  z.strictObject({
    ...scheduleFields,
    kind: z.literal("cron"),
    /** A cron expression with 5 fields: minute, hour, day of month, month, day of week. */
    expression: z.string().trim().min(1, "Enter a cron expression with 5 fields."),
  }),
]);
export type RoutineSchedule = z.infer<typeof routineScheduleSchema>;

export const routineWorkLocationSchema = z.enum(["new_worktree", "current_checkout"]);
export type RoutineWorkLocation = z.infer<typeof routineWorkLocationSchema>;
export const ROUTINE_WORK_LOCATION_LABELS = {
  new_worktree: "New worktree",
  current_checkout: "Current checkout",
} satisfies Record<RoutineWorkLocation, string>;

/** Tells why the sessions of a Routine cannot use a target branch, or null. */
export const routineTargetBranchProblem = (
  workLocation: RoutineWorkLocation,
  targetBranch: GitTargetBranch,
): string | null =>
  workspaceSessionAllowsTargetBranch(
    workLocation === "new_worktree" ? "local_worktree" : "local_repo_root",
    targetBranch,
  )
    ? null
    : WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE;

export const routineSettingsSchema = z.strictObject({
  /** The name also becomes the title of each session of the Routine. */
  name: withMaxUtf16Length(
    z.string().trim().min(1, "Enter a name."),
    WORKSPACE_SESSION_MANUAL_TITLE_LIMIT,
  ),
  prompt: z.string().refine((prompt) => prompt.trim().length > 0, "Enter a prompt."),
  schedule: routineScheduleSchema,
  /** The model with its options. It also names the harness profile. */
  model: agentSessionModelSelectionSchema,
  runnerId: runnerIdSchema,
  workLocation: routineWorkLocationSchema,
  targetBranch: gitTargetBranchSchema,
  customAgentRoleId: z.string().min(1).nullable(),
  /** The newest sessions that the cleanup keeps. Null keeps all sessions. */
  sessionsToKeep: z
    .number({ error: "Enter a number of sessions." })
    .int("Enter a whole number of sessions.")
    .min(1, "Keep at least one session.")
    .max(
      ROUTINE_MAX_SESSIONS_TO_KEEP,
      `Keep at most ${ROUTINE_MAX_SESSIONS_TO_KEEP} sessions, or All.`,
    )
    .nullable(),
});
export type RoutineSettings = z.infer<typeof routineSettingsSchema>;

export const routineStateSchema = z.enum(["active", "paused", "completed"]);
export type RoutineState = z.infer<typeof routineStateSchema>;

export const routineRunResultSchema = z.enum([
  "starting",
  "started",
  "skipped",
  "missed",
  "failed",
]);
export type RoutineRunResult = z.infer<typeof routineRunResultSchema>;

export const routineRunReasonCodeSchema = z.enum([
  "host_unavailable",
  "runner_unavailable",
  "harness_unavailable",
  "check_failed",
  "previous_run_active",
  "routine_paused",
  "schedule_changed",
  "workspace_closed",
  "launch_failed",
  "delivery_unconfirmed",
  "host_stopped",
]);
export type RoutineRunReasonCode = z.infer<typeof routineRunReasonCodeSchema>;

export const routineRunReasonSchema = z.strictObject({
  code: routineRunReasonCodeSchema,
  /** The cause and what to do. It never holds a time or another value of one run. */
  message: z.string().min(1),
});
export type RoutineRunReason = z.infer<typeof routineRunReasonSchema>;

const routineSessionSchema = z.strictObject({ id: z.string().min(1), archived: z.boolean() });

/** One due time or one **Run now** of a Routine, with its result. */
export const routineRunSchema = z.strictObject({
  id: z.string().min(1),
  routineId: z.string().min(1),
  trigger: z.enum(["schedule", "manual"]),
  /** When the run belongs in the history: its due time, or the moment of **Run now**. */
  at: z.iso.datetime(),
  /** Null for a manual run. */
  dueAt: z.iso.datetime().nullable(),
  startedAt: z.iso.datetime().nullable(),
  result: routineRunResultSchema,
  /** Every result other than `starting` and `started` has a reason. */
  reason: routineRunReasonSchema.nullable(),
  /** The session of the run. Null when no session exists. */
  session: routineSessionSchema.nullable(),
  /** The session of an earlier run that blocked this one. Null when it no longer exists. */
  blockingSession: routineSessionSchema.nullable(),
});
export type RoutineRun = z.infer<typeof routineRunSchema>;

/** A saved prompt with a schedule. Each due time starts a new Workspace Session with the prompt. */
export const routineSchema = z.strictObject({
  id: z.string().min(1),
  workspaceId: workspaceIdSchema,
  /** The runner is null after the user forgot it. The Routine then needs another runner. */
  settings: routineSettingsSchema.extend({ runnerId: runnerIdSchema.nullable() }),
  state: routineStateSchema,
  /** The schedule in words, without its time zone. */
  scheduleText: z.string().min(1),
  nextRunAt: z.iso.datetime().nullable(),
  /** The due time that waits for the runner of `settings`, or for its harness. */
  waiting: z.strictObject({ dueAt: z.iso.datetime(), until: z.iso.datetime() }).nullable(),
  lastRun: routineRunSchema.nullable(),
  cleanupFailure: z.string().min(1).nullable(),
});
export type Routine = z.infer<typeof routineSchema>;

export const routineRefSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  routineId: z.string().min(1),
});
export type RoutineRef = z.infer<typeof routineRefSchema>;

export const routineCreateInputSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  settings: routineSettingsSchema,
});
export type RoutineCreateInput = z.infer<typeof routineCreateInputSchema>;

export const routineChangesSchema = routineSettingsSchema.partial();
export type RoutineChanges = z.infer<typeof routineChangesSchema>;

export const routineUpdateInputSchema = routineRefSchema.extend({ changes: routineChangesSchema });
export type RoutineUpdateInput = z.infer<typeof routineUpdateInputSchema>;

export const routineSetPausedInputSchema = routineRefSchema.extend({ paused: z.boolean() });
export type RoutineSetPausedInput = z.infer<typeof routineSetPausedInputSchema>;

export const routineSchedulePreviewInputSchema = z.strictObject({
  schedule: routineScheduleSchema,
});
export type RoutineSchedulePreviewInput = z.infer<typeof routineSchedulePreviewInputSchema>;

export const routineSchedulePreviewSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("valid"),
    text: z.string().min(1),
    nextRunAt: z.iso.datetime(),
  }),
  /** `field` names the schedule field, such as `expression`. */
  z.strictObject({
    status: z.literal("invalid"),
    field: z.string().min(1),
    message: z.string().min(1),
  }),
]);
export type RoutineSchedulePreview = z.infer<typeof routineSchedulePreviewSchema>;

/** The details of a Routine command that a setting refuses. `field` names it, such as `model`. */
export const routineSettingRefusedDetailsSchema = z.strictObject({
  reason: z.literal("routine_setting_refused"),
  field: z.string().min(1),
});

/** Null reads the runs of every open workspace. */
export const routineHistoryInputSchema = z.strictObject({
  workspaceId: workspaceIdSchema.nullable(),
});
export type RoutineHistoryInput = z.infer<typeof routineHistoryInputSchema>;

/** A change of one Routine and its runs. */
export const routinesChangedSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  routineId: z.string().min(1),
});
export type RoutinesChanged = z.infer<typeof routinesChangedSchema>;
