import { z } from "zod";
import { gitTargetBranchSchema } from "./git-schemas";
import type { OdtRoutineToolName } from "./odt-tool-names";
import { subagentModelFields } from "./odt-subagent-tool-schemas";
import { odtToolWorkspaceIdSchema } from "./odt-tool-workspace-id-schema";
import {
  routineRunResultSchema,
  routineSettingsSchema,
  routineStateSchema,
} from "./routine-schemas";

/**
 * How long a call that waits for the user can run. OpenDucktor and each harness limit a tool call
 * at a different place. Every place uses this one value.
 */
export const ODT_ROUTINE_APPROVAL_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;

const workspaceId = odtToolWorkspaceIdSchema;
const routineId = z.string().trim().min(1);
/** Some models send an empty text for a field that they leave out. The host reads it as omitted. */
const optionalText = z.string().trim().optional();

/** The characters of a prompt that a reply shows, unless the agent asks for one Routine. */
export const ROUTINE_TOOL_PROMPT_PREVIEW = 300;

/**
 * The settings that an agent gives. Each session carries these schemas in its context, so only a
 * field that its name does not explain has a description. A schedule is one text, because agents
 * write cron well, and an object with fields for each kind takes six times the room.
 */
const settings = {
  name: routineSettingsSchema.shape.name,
  prompt: routineSettingsSchema.shape.prompt,
  schedule: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Cron with 5 fields, or YYYY-MM-DDTHH:MM for one run. It is local time. If the user names a zone, add it: 0 9 * * 1 Asia/Tokyo.",
    ),
  model: z
    .strictObject({
      ...subagentModelFields,
      speed: subagentModelFields.speed.describe("Only if requested."),
    })
    .optional()
    .describe("From odt_list_subagent_models. effort is one of its efforts, or null for none."),
  runner: optionalText.describe("Name or ID."),
  role: z.string().trim().nullable().optional().describe("Name or ID of a custom role."),
  currentCheckout: z
    .boolean()
    .optional()
    .describe("Run in the checkout of the user, not in a new worktree. Only on user request."),
  targetBranch: gitTargetBranchSchema.optional(),
  sessionsToKeep: routineSettingsSchema.shape.sessionsToKeep
    .optional()
    .describe("Older sessions are archived. null keeps all."),
};
const createSettingsSchema = z.strictObject({
  ...settings,
  prompt: settings.prompt.describe(
    "All instructions and facts that the session needs. It does not see this conversation.",
  ),
});
export type RoutineToolSettings = z.infer<typeof createSettingsSchema>;
/** An agent reads the list before it changes a Routine, so the list shows it the form of each value. */
const changesSchema = z
  .strictObject({
    name: settings.name,
    prompt: settings.prompt.describe(
      "The complete text with your change in it. Read the full old text first.",
    ),
    schedule: z.string().trim().min(1).describe("In the form of the list."),
    model: settings.model,
    runner: optionalText,
    role: z.string().trim().nullable().optional(),
    currentCheckout: z.boolean().optional(),
    targetBranch: settings.targetBranch,
    sessionsToKeep: routineSettingsSchema.shape.sessionsToKeep.optional(),
  })
  .partial();
export type RoutineToolChanges = z.infer<typeof changesSchema>;

const updateRoutineSchema = changesSchema
  .extend({
    workspaceId,
    routineId,
    state: z.enum(["active", "paused"]).optional().describe("Resume or pause. Send it alone."),
  })
  .refine(
    ({ workspaceId: _workspace, routineId: _routine, state, ...changes }) =>
      (state === undefined) === Object.values(changes).some((value) => value !== undefined),
    { message: "Give state alone, or at least one setting." },
  );

/** A time with the offset of the time zone of the Routine, so that an agent reads the local time. */
const localTimeSchema = z.iso.datetime({ offset: true });

const listedRoutineSchema = z.strictObject({
  routineId: z.string().min(1),
  name: z.string().min(1),
  state: routineStateSchema,
  /** Cut at `ROUTINE_TOOL_PROMPT_PREVIEW`, with an ellipsis, unless the agent asked for it. */
  prompt: z.string(),
  /** The text that `odt_create_routine` accepts, with its time zone. */
  schedule: z.string().min(1),
  nextRunAt: localTimeSchema.nullable(),
  /** The model that `odt_create_routine` accepts. */
  model: z.strictObject({
    runtimeKind: z.string().min(1),
    runtimeProfileId: z.string().min(1).optional(),
    providerId: z.string(),
    modelId: z.string(),
    effort: z.string().nullable(),
    speed: z.string().optional(),
  }),
  /** The name of the runner. Null: the Routine needs another runner. */
  runner: z.string().nullable(),
  currentCheckout: z.boolean(),
  targetBranch: gitTargetBranchSchema,
  role: z.string().nullable(),
  sessionsToKeep: z.number().int().nullable(),
  lastRun: z
    .strictObject({
      result: routineRunResultSchema,
      at: localTimeSchema,
      reason: z.string().optional(),
    })
    .nullable(),
});
export type ListedRoutine = z.infer<typeof listedRoutineSchema>;

/** A created or changed Routine. The Routine card of a chat reads only this value. */
export const routineToolViewSchema = listedRoutineSchema.extend({
  workspaceId: z.string().min(1),
  timeZone: z.string().min(1),
  /** The schedule in words. */
  scheduleText: z.string().min(1),
});
export type RoutineToolView = z.infer<typeof routineToolViewSchema>;

export const ODT_ROUTINE_TOOL_SCHEMAS = {
  odt_list_routines: z.strictObject({ workspaceId, routineId: optionalText }),
  odt_create_routine: createSettingsSchema.extend({ workspaceId }),
  odt_update_routine: updateRoutineSchema,
  odt_delete_routine: z.strictObject({ workspaceId, routineId }),
} satisfies Record<OdtRoutineToolName, z.ZodObject>;

const routineToolResultSchema = z.strictObject({ routine: routineToolViewSchema });
export type RoutineToolResult = z.infer<typeof routineToolResultSchema>;
export const ODT_ROUTINE_TOOL_RESPONSE_SCHEMAS = {
  odt_list_routines: z.strictObject({ routines: z.array(listedRoutineSchema) }),
  odt_create_routine: routineToolResultSchema,
  odt_update_routine: routineToolResultSchema,
  odt_delete_routine: z.strictObject({ routineId: z.string().min(1), name: z.string().min(1) }),
} satisfies Record<OdtRoutineToolName, z.ZodType>;
