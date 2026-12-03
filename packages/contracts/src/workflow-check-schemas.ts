import { z } from "zod";
import { issueTypeSchema } from "./issue-type-schemas";
import { workflowNotificationKindSchema } from "./notification-schemas";
import { workflowArtifactIdSchema, workflowIdSchema } from "./workflow-condition-schemas";
import { workflowProblemSchema } from "./workflow-library-schemas";

/** The parts of a workflow that a draft comparison reports. */
export const WORKFLOW_COMPARISON_PARTS = [
  "workflow",
  "issue_types",
  "states",
  "transitions",
  "buttons",
  "button_order",
  "button_priority",
  "steps",
  "launches",
  "launch_order",
  "artifacts",
  "verdicts",
  "roles",
  "prompts",
  "signals",
  "automations",
] as const;
export const workflowComparisonPartSchema = z.enum(WORKFLOW_COMPARISON_PARTS);
export type WorkflowComparisonPart = z.infer<typeof workflowComparisonPartSchema>;

/** The ID of an element in its part. */
const workflowElementIdSchema = z
  .string()
  .min(1)
  .describe(
    "The element ID in its part. A verdict is `artifact/verdict`, a launch action is `step/launch`, and a rule of a rule list is `rule[N]`, where N counts from 0.",
  );

/** One element of a workflow, as the edit and comparison results name it. */
export const workflowElementReferenceSchema = z.strictObject({
  part: workflowComparisonPartSchema,
  id: workflowElementIdSchema,
});
export type WorkflowElementReference = z.infer<typeof workflowElementReferenceSchema>;

/** A value short enough to show in a comparison. Null: the field is not set. */
const comparisonValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A changed field. A long or structured value has no `before` and `after`. */
export const workflowFieldChangeSchema = z.strictObject({
  field: z.string().min(1),
  before: comparisonValueSchema.optional(),
  after: comparisonValueSchema.optional(),
});
export type WorkflowFieldChange = z.infer<typeof workflowFieldChangeSchema>;

export const workflowItemChangeSchema = z.strictObject({
  id: workflowElementIdSchema,
  fields: z.array(workflowFieldChangeSchema).min(1),
});
export type WorkflowItemChange = z.infer<typeof workflowItemChangeSchema>;

/**
 * The changes of one part. The part and each ID form an element reference. A comparison leaves out
 * a part without changes.
 */
export const workflowPartChangesSchema = z.strictObject({
  part: workflowComparisonPartSchema,
  added: z.array(workflowElementIdSchema),
  removed: z.array(workflowElementIdSchema),
  updated: z.array(workflowItemChangeSchema),
  /** The order of the items changed, such as the board order or the step order. */
  orderChanged: z.boolean(),
});
export type WorkflowPartChanges = z.infer<typeof workflowPartChangesSchema>;

/** A draft compared with the latest published version. The canvas layout does not count. */
export const workflowDraftComparisonSchema = z.discriminatedUnion("outcome", [
  /** The workflow has no published version, so all of the draft is new. */
  z.strictObject({ outcome: z.literal("unpublished") }),
  z.strictObject({
    outcome: z.literal("compared"),
    /** The published version that the draft is compared with. */
    version: z.number().int().positive(),
    /** Empty when the draft equals the version. */
    changes: z.array(workflowPartChangesSchema),
  }),
]);
export type WorkflowDraftComparison = z.infer<typeof workflowDraftComparisonSchema>;

/** One input of a simulated task. The simulation applies the inputs in order. */
export const workflowSimulationInputItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("button"), actionId: workflowIdSchema }),
  z.strictObject({
    kind: z.literal("agent_event"),
    eventId: workflowIdSchema,
    roleId: workflowIdSchema.optional().describe("The sending role. Omit to skip the role check."),
    note: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal("artifact_save"),
    artifactId: workflowArtifactIdSchema,
    verdict: workflowIdSchema.optional().describe("Required for a review artifact."),
    roleId: workflowIdSchema.optional().describe("The saving role. Omit to save as the user."),
  }),
]);
export type WorkflowSimulationInputItem = z.infer<typeof workflowSimulationInputItemSchema>;

/** The task of a simulation: its issue type, its pull request, and its inputs. */
export const workflowSimulationTaskSchema = z.strictObject({
  issueType: issueTypeSchema,
  hasPullRequest: z.boolean().optional(),
  inputs: z.array(workflowSimulationInputItemSchema).max(100),
});
export type WorkflowSimulationTask = z.infer<typeof workflowSimulationTaskSchema>;

/** The state of one workflow artifact of the simulated task. */
const workflowSimulationArtifactSchema = z.strictObject({
  present: z.boolean(),
  verdict: workflowIdSchema.optional(),
});

const workflowSimulationStepStateSchema = z.strictObject({
  id: workflowIdSchema,
  required: z.boolean(),
  available: z.boolean(),
  completed: z.boolean(),
});

/** The simulated task at one point. */
export const workflowSimulationSnapshotSchema = z.strictObject({
  state: workflowIdSchema,
  hasPullRequest: z.boolean(),
  /** The available buttons, in board order. */
  buttons: z.array(workflowIdSchema),
  /** The launch actions that the task can start now, in launch order. */
  launches: z.array(workflowIdSchema),
  artifacts: z.record(workflowArtifactIdSchema, workflowSimulationArtifactSchema),
  workflowSteps: z.array(workflowSimulationStepStateSchema),
});
export type WorkflowSimulationSnapshot = z.infer<typeof workflowSimulationSnapshotSchema>;

export const workflowSimulationNotificationSchema = z.strictObject({
  kind: workflowNotificationKindSchema,
  title: z.string(),
  body: z.string(),
  preferredRole: workflowIdSchema.optional(),
});
export type WorkflowSimulationNotification = z.infer<typeof workflowSimulationNotificationSchema>;

/** The result of one input, and the task after it. A denied input changes nothing. */
export const workflowSimulationStepResultSchema = workflowSimulationSnapshotSchema.extend({
  input: workflowSimulationInputItemSchema,
  outcome: z.enum(["accepted", "denied"]),
  /** Why the simulation denied the input. */
  reason: z.string().optional(),
  /** What an accepted input did when it sent no transition. */
  note: z.string().optional(),
  /** The transition that the input sent. */
  eventId: workflowIdSchema.optional(),
  /** The state before the input, when the input moved the task. */
  from: workflowIdSchema.optional(),
  /** The launch action that the input starts: a session button, or the launch after a transition. */
  launchActionId: workflowIdSchema.optional(),
  notification: workflowSimulationNotificationSchema.optional(),
  /** The Autopilot signal of the transition. */
  signal: workflowIdSchema.optional(),
  /** What a `worktree.reset` host effect cleared: review artifact IDs and `pull_request`. */
  cleared: z.array(z.string()).optional(),
});
export type WorkflowSimulationStepResult = z.infer<typeof workflowSimulationStepResultSchema>;

export const workflowSimulationResultSchema = z.discriminatedUnion("outcome", [
  /** Errors stop the workflow from compiling, so nothing ran. */
  z.strictObject({ outcome: z.literal("problems"), problems: z.array(workflowProblemSchema) }),
  z.strictObject({
    outcome: z.literal("simulated"),
    initial: workflowSimulationSnapshotSchema,
    steps: z.array(workflowSimulationStepResultSchema),
  }),
]);
export type WorkflowSimulationResult = z.infer<typeof workflowSimulationResultSchema>;
