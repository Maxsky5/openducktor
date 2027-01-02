import {
  ODT_ROUTINE_TOOL_SCHEMAS,
  type OdtRoutineToolName,
  parseJsonWith,
  ROUTINE_WORK_LOCATION_LABELS,
  routineToolViewSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import { plural } from "../../lib/plural";
import { canonicalTargetBranch } from "../../lib/target-branch";
import {
  noNextRunText,
  routineInstantWithZone,
  routineModelText,
} from "../../routines/routine-labels";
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

/** What the card of a Routine shows under its name. */
export const transcriptRoutineFacts = (
  routine: TranscriptRoutine,
): readonly { label: string; value: string }[] => {
  const { model, nextRunAt, timeZone } = routine;
  return [
    { label: "Schedule", value: routine.scheduleText },
    {
      label: "Next run",
      value: nextRunAt ? routineInstantWithZone(nextRunAt, timeZone) : noNextRunText(routine),
    },
    { label: "Model", value: routineModelText(model.runtimeKind, model.modelId, model.effort) },
    { label: "Runner", value: routine.runner ?? "No runner" },
    {
      label: "Work location",
      value:
        ROUTINE_WORK_LOCATION_LABELS[routine.currentCheckout ? "current_checkout" : "new_worktree"],
    },
    { label: "Target branch", value: canonicalTargetBranch(routine.targetBranch) },
  ];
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
