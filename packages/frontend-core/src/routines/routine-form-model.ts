import {
  type AgentSessionModelSelection,
  type GitTargetBranch,
  type Routine,
  ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
  type RoutineChanges,
  type RoutineSchedule,
  routineScheduleSchema,
  type RoutineSettings,
  routineSettingRefusedDetailsSchema,
  routineSettingsSchema,
  routineTargetBranchProblem,
  type RoutineWeekday,
  type RoutineWorkLocation,
} from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import { routinePromptDraft, routinePromptText } from "./routine-prompt";

/** Every schedule choice keeps its own input, so a change of the choice loses no value. */
export type RoutineScheduleDraft = {
  kind: RoutineSchedule["kind"];
  /** `YYYY-MM-DD`, or empty. */
  date: string;
  /** `HH:MM`, or empty. */
  time: string;
  minute: string;
  days: readonly RoutineWeekday[];
  expression: string;
  timeZone: string;
};

export type RoutineFormValues = {
  workspaceId: string;
  name: string;
  prompt: AgentChatComposerDraft;
  schedule: RoutineScheduleDraft;
  /** Null uses the default model of the repository. */
  model: AgentSessionModelSelection | null;
  /** Null uses the runner that a new session of the workspace uses. */
  runnerId: string | null;
  workLocation: RoutineWorkLocation;
  /** Null uses the default target branch of the repository. */
  targetBranch: GitTargetBranch | null;
  customAgentRoleId: string | null;
  keepsAllSessions: boolean;
  sessionsToKeep: string;
};

/** The values that the form shows for a choice that the user did not make. */
export type RoutineFormDefaults = {
  model: AgentSessionModelSelection | null;
  runnerId: string | null;
  targetBranch: GitTargetBranch | null;
};

/**
 * The fields with an error message, in the order of the form. A schedule field has the prefix
 * `schedule.`, as the host names it.
 */
const FORM_FIELDS = [
  "name",
  "prompt",
  "schedule.localDateTime",
  "schedule.minute",
  "schedule.time",
  "schedule.days",
  "schedule.expression",
  "schedule.timeZone",
  "model",
  "runnerId",
  "workLocation",
  "targetBranch",
  "customAgentRoleId",
  "sessionsToKeep",
] as const;
export type RoutineFormField = (typeof FORM_FIELDS)[number];
export type RoutineFormErrors = Partial<Record<RoutineFormField, string>>;

const WEEKDAYS: readonly RoutineWeekday[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
];

export const deviceTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const newScheduleDraft = (timeZone: string): RoutineScheduleDraft => ({
  kind: "daily",
  date: "",
  time: "08:00",
  minute: "0",
  days: WEEKDAYS,
  expression: "",
  timeZone,
});

const scheduleDraftOf = (schedule: RoutineSchedule): RoutineScheduleDraft => {
  const draft = { ...newScheduleDraft(schedule.timeZone), kind: schedule.kind };
  switch (schedule.kind) {
    case "once": {
      const [date = "", time = ""] = schedule.localDateTime.split("T");
      return { ...draft, date, time };
    }
    case "hourly":
      return { ...draft, minute: String(schedule.minute) };
    case "daily":
      return { ...draft, time: schedule.time };
    case "weekly":
      return { ...draft, time: schedule.time, days: schedule.days };
    case "cron":
      return { ...draft, expression: schedule.expression };
  }
};

export const newRoutineFormValues = (workspaceId: string): RoutineFormValues => ({
  workspaceId,
  name: "",
  prompt: routinePromptDraft(""),
  schedule: newScheduleDraft(deviceTimeZone()),
  model: null,
  runnerId: null,
  workLocation: "new_worktree",
  targetBranch: null,
  customAgentRoleId: null,
  keepsAllSessions: false,
  sessionsToKeep: String(ROUTINE_DEFAULT_SESSIONS_TO_KEEP),
});

export const routineFormValues = ({ workspaceId, settings }: Routine): RoutineFormValues => ({
  workspaceId,
  name: settings.name,
  prompt: routinePromptDraft(settings.prompt),
  schedule: scheduleDraftOf(settings.schedule),
  model: settings.model,
  runnerId: settings.runnerId,
  workLocation: settings.workLocation,
  targetBranch: settings.targetBranch,
  customAgentRoleId: settings.customAgentRoleId,
  keepsAllSessions: settings.sessionsToKeep === null,
  sessionsToKeep: String(settings.sessionsToKeep ?? ROUTINE_DEFAULT_SESSIONS_TO_KEEP),
});

const wholeNumber = (text: string): number =>
  /^\d+$/u.test(text.trim()) ? Number(text) : Number.NaN;

const scheduleCandidate = (draft: RoutineScheduleDraft): RoutineSchedule => {
  const { kind, timeZone, time } = draft;
  switch (kind) {
    case "once":
      return { kind, timeZone, localDateTime: `${draft.date}T${time}` };
    case "hourly":
      return { kind, timeZone, minute: wholeNumber(draft.minute) };
    case "daily":
      return { kind, timeZone, time };
    case "weekly":
      return { kind, timeZone, time, days: [...draft.days] };
    case "cron":
      return { kind, timeZone, expression: draft.expression };
  }
};

/** The schedule of a complete draft, or null while a field is missing or invalid. */
export const routineScheduleOf = (draft: RoutineScheduleDraft): RoutineSchedule | null =>
  routineScheduleSchema.safeParse(scheduleCandidate(draft)).data ?? null;

const isFormField = (field: string): field is RoutineFormField =>
  FORM_FIELDS.some((known) => known === field);

/** The first field with an error, in the order of the form. */
export const firstRoutineFormError = (errors: RoutineFormErrors): RoutineFormField | null =>
  FORM_FIELDS.find((field) => errors[field] !== undefined) ?? null;

/** The message of the first schedule field with an error, or null. */
export const routineScheduleError = (errors: RoutineFormErrors): string | null => {
  const field = FORM_FIELDS.find((name) => name.startsWith("schedule.") && errors[name]);
  return (field && errors[field]) ?? null;
};

/** The settings of the form, or the reason beside each field that is missing or invalid. */
export const readRoutineForm = (
  values: RoutineFormValues,
  defaults: RoutineFormDefaults,
): { settings: RoutineSettings; errors: null } | { settings: null; errors: RoutineFormErrors } => {
  const errors: RoutineFormErrors = {};
  const model = values.model ?? defaults.model;
  const runnerId = values.runnerId ?? defaults.runnerId;
  const targetBranch = values.targetBranch ?? defaults.targetBranch;
  if (!model) errors.model = "Select a model.";
  if (!runnerId) errors.runnerId = "Select a runner.";
  if (!targetBranch) errors.targetBranch = "Select a target branch.";
  else {
    const problem = routineTargetBranchProblem(values.workLocation, targetBranch);
    if (problem) errors.targetBranch = problem;
  }
  const parsed = routineSettingsSchema.safeParse({
    name: values.name,
    prompt: routinePromptText(values.prompt),
    schedule: scheduleCandidate(values.schedule),
    model,
    runnerId,
    workLocation: values.workLocation,
    targetBranch,
    customAgentRoleId: values.customAgentRoleId,
    sessionsToKeep: values.keepsAllSessions ? null : wholeNumber(values.sessionsToKeep),
  });
  for (const { path, message } of parsed.error?.issues ?? []) {
    const field = path[0] === "schedule" ? `schedule.${String(path[1])}` : String(path[0]);
    if (isFormField(field)) errors[field] ??= message;
  }
  // A new form has a time, so mostly only the date is missing.
  const { kind, date, time } = values.schedule;
  if (kind === "once" && date === "" && time !== "")
    errors["schedule.localDateTime"] = "Enter a date.";
  return parsed.success && firstRoutineFormError(errors) === null
    ? { settings: parsed.data, errors: null }
    : { settings: null, errors };
};

/**
 * The settings that differ from the saved ones. A prompt that the user did not touch stays as it
 * is saved, because the editor can write the same references in another form.
 */
export const routineFormChanges = (
  { settings: saved }: Pick<Routine, "settings">,
  settings: RoutineSettings,
  isPromptTouched: boolean,
): RoutineChanges => {
  const isSame = (key: keyof RoutineSettings): boolean =>
    replaceEqualDeep(saved[key], settings[key]) === saved[key];
  const changes: RoutineChanges = { ...settings };
  for (const key of routineSettingsSchema.keyof().options)
    if (isSame(key) || (key === "prompt" && !isPromptTouched)) delete changes[key];
  return changes;
};

/** The field and the message of a setting that the host refused, or null for another failure. */
export const refusedRoutineSetting = (cause: unknown): RoutineFormErrors | null => {
  if (!(cause instanceof HostInvokeError)) return null;
  const details = routineSettingRefusedDetailsSchema.safeParse(cause.details);
  return details.success && isFormField(details.data.field)
    ? { [details.data.field]: cause.message }
    : null;
};
