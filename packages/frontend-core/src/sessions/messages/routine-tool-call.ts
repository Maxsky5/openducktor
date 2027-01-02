import {
  type GitTargetBranch,
  ODT_ROUTINE_TOOL_SCHEMAS,
  type OdtRoutineToolName,
  parseJsonWith,
  type Routine,
  ROUTINE_WORK_LOCATION_LABELS,
  routineToolViewSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import { plural } from "../../lib/plural";
import { canonicalTargetBranch } from "../../lib/target-branch";
import { routineProblem } from "../../routines/routine-labels";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { getToolLifecyclePhase, hasNonEmptyText } from "./tool-lifecycle";
import { parseCompletedToolOutput } from "./tool-output-utils";

// Non-strict projections, so a transcript stays readable when a later host adds a field.
const shown = routineToolViewSchema.shape;
const transcriptRoutineSchema = z.object({
  routineId: shown.routineId,
  workspaceId: shown.workspaceId,
  name: shown.name,
  state: shown.state,
  prompt: shown.prompt,
  schedule: shown.schedule,
  timeZone: shown.timeZone,
  scheduleText: shown.scheduleText,
  nextRunAt: shown.nextRunAt,
  model: z.object({
    runtimeKind: z.string(),
    modelId: z.string(),
    effort: z.string().nullable(),
  }),
  runner: shown.runner,
  currentCheckout: shown.currentCheckout,
  targetBranch: shown.targetBranch,
});
/** The Routine that a create or update call returned, as its card shows it. */
export type TranscriptRoutine = z.infer<typeof transcriptRoutineSchema>;

const routineResultSchema = z.object({ routine: transcriptRoutineSchema });
const routineListSchema = z.object({ routines: z.array(z.unknown()) });
const deletedRoutineSchema = z.object({ name: z.string() });

/** The names of the Routine tools in the transcript and tool details. */
export const ROUTINE_TOOL_DISPLAY_NAMES = {
  odt_list_routines: "List Routines",
  odt_create_routine: "Create Routine",
  odt_update_routine: "Update Routine",
  odt_delete_routine: "Delete Routine",
} as const satisfies Record<OdtRoutineToolName, string>;

/** The Routine of a completed create or update call, or null for a rejected or failed call. */
export const readRoutineToolResult = (meta: ToolMeta): TranscriptRoutine | null =>
  parseCompletedToolOutput(routineResultSchema, meta)?.routine ?? null;

/** A completed create or update call with a result that names no Routine. */
export const isInvalidRoutineToolResult = (
  meta: ToolMeta,
  routine: TranscriptRoutine | null,
): boolean =>
  routine === null && getToolLifecyclePhase(meta) === "completed" && hasNonEmptyText(meta.output);

export const INVALID_ROUTINE_TOOL_RESULT_MESSAGE =
  "OpenDucktor returned an invalid Routine result. Open the tool details to inspect the response.";

/** What the card of a Routine shows, from the call or from the current Routine. */
export type RoutineCardView = {
  name: string;
  state: Routine["state"];
  scheduleText: string;
  /** A schedule for one run already names its only date, and a cron expression shows as code. */
  scheduleKind: "once" | "cron" | "words";
  nextRunAt: string | null;
  /** What stops or delays the next run now. */
  problem: string | null;
  timeZone: string;
  /** The prompt without its empty lines, because the card shows only its first lines. */
  promptStart: string;
  runtimeKind: string;
  /** The model and its effort. The icon of the harness stands beside it. */
  model: string;
  /** Null when the Routine needs another runner. */
  runner: string | null;
  place: string;
};

const modelText = (modelId: string, effort: string | null | undefined): string =>
  effort ? `${modelId} · ${effort}` : modelId;

const withoutEmptyLines = (text: string): string => text.trim().replace(/\n\s*\n/gu, "\n");

const placeText = (isCurrentCheckout: boolean, targetBranch: GitTargetBranch): string =>
  `${ROUTINE_WORK_LOCATION_LABELS[isCurrentCheckout ? "current_checkout" : "new_worktree"]} · ${canonicalTargetBranch(targetBranch)}`;

/** The card of a Routine as its call saved it. */
export const savedRoutineCard = (routine: TranscriptRoutine): RoutineCardView => {
  const { model, name, nextRunAt, prompt, runner, schedule, scheduleText, state, timeZone } =
    routine;
  // The call gives a date for one run, and a cron expression for every other schedule.
  const isCron = schedule.startsWith(scheduleText);
  return {
    name,
    state,
    scheduleText,
    scheduleKind: /^\d{4}-/u.test(schedule) ? "once" : isCron ? "cron" : "words",
    nextRunAt,
    problem: runner === null ? "Needs a runner" : null,
    timeZone,
    promptStart: withoutEmptyLines(prompt),
    runtimeKind: model.runtimeKind,
    model: modelText(model.modelId, model.effort),
    runner,
    place: placeText(routine.currentCheckout, routine.targetBranch),
  };
};

/** The card of the current Routine. */
export const currentRoutineCard = (
  routine: Routine,
  runner: string | undefined,
): RoutineCardView => {
  const { settings, state, scheduleText, nextRunAt } = routine;
  const { model, schedule } = settings;
  const { kind } = schedule;
  return {
    name: settings.name,
    state,
    scheduleText,
    scheduleKind: kind === "once" || kind === "cron" ? kind : "words",
    nextRunAt,
    problem: routineProblem(routine, runner),
    timeZone: schedule.timeZone,
    promptStart: withoutEmptyLines(settings.prompt),
    runtimeKind: model.runtimeKind,
    model: modelText(model.modelId, model.variant),
    runner: runner ?? null,
    place: placeText(settings.workLocation === "current_checkout", settings.targetBranch),
  };
};

/** The summary line of a Routine tool call: the name of the Routine, or what the call found. */
export const routineToolSummary = (tool: OdtRoutineToolName, meta: ToolMeta): string => {
  const output = getToolLifecyclePhase(meta) === "completed" ? meta.output : undefined;
  switch (tool) {
    case "odt_list_routines": {
      const list = parseJsonWith(routineListSchema, output);
      return list ? plural(list.routines.length, "Routine") : "";
    }
    case "odt_create_routine":
      return (
        readRoutineToolResult(meta)?.name ??
        ODT_ROUTINE_TOOL_SCHEMAS.odt_create_routine.shape.name.safeParse(meta.input?.name).data ??
        ""
      );
    case "odt_update_routine":
      return readRoutineToolResult(meta)?.name ?? "";
    case "odt_delete_routine":
      return parseJsonWith(deletedRoutineSchema, output)?.name ?? "";
  }
};
