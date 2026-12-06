import { z } from "zod";
import { notificationKindSettingSchema } from "./notification-schemas";
import { issueTypeSchema } from "./issue-type-schemas";
import { agentPromptPlaceholderSchema } from "./prompt-schemas";
import {
  workflowComparisonPartSchema,
  workflowElementReferenceSchema,
} from "./workflow-check-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";
import {
  workflowActionDefinitionSchema,
  workflowActionRuleSchema,
  workflowAgentStepDefinitionSchema,
  workflowArtifactDefinitionSchema,
  workflowArtifactVerdictSchema,
  workflowAutomationDefinitionSchema,
  workflowEventDefinitionSchema,
  workflowIssueTypeDefinitionSchema,
  workflowLaunchActionDefinitionSchema,
  workflowLaunchOrderRuleSchema,
  workflowRoleDefinitionSchema,
  workflowSignalDefinitionSchema,
  workflowStateDefinitionSchema,
  workflowStateNotificationSchema,
} from "./workflow-definition-schemas";
import {
  workflowProblemSchema,
  workflowPromptPurposeSchema,
  workflowPromptSchema,
} from "./workflow-library-schemas";

// The inputs of the tools that edit a workflow draft. Each field takes its shape from the
// workflow definition schemas, so a tool input cannot drift from the document format. The bridge
// adds `workspaceId` and `caller`, so the inputs do not hold them.

/** An optional field that `null` removes. */
const clearable = <Schema extends z.ZodType>(schema: Schema) => schema.nullable().optional();

const renameSchema = z.strictObject({ from: workflowIdSchema, to: workflowIdSchema });

/** How every batch edit tool applies its input. The tool descriptions end with it. */
export const WORKFLOW_DRAFT_BATCH_RULES =
  "One atomic batch, in this order: add, update, rename, remove, then order. update uses the IDs from before the rename. A new item without id gets an ID from its label. A rename updates every reference. null clears a field.";

/** The parts of a batch that every list of a draft has. */
const batchFields = <Add extends z.ZodType, Update extends z.ZodType>(
  add: Add,
  update: Update,
) => ({
  add: z.array(add).optional(),
  update: z.array(update).optional(),
  rename: z.array(renameSchema).optional(),
  remove: z.array(workflowIdSchema).optional(),
});

const state = workflowStateDefinitionSchema.shape;
const notification = workflowStateNotificationSchema.shape;

export const workflowStateNotificationEditSchema = z
  .strictObject({
    kind: notification.kind.optional(),
    defaultSetting: notificationKindSettingSchema.partial().optional(),
    label: notification.label.optional(),
    description: notification.description.optional(),
    title: notification.title.optional(),
    body: notification.body.optional(),
    status: notification.status.optional(),
    route: notification.route.optional(),
    role: clearable(notification.role.unwrap()),
  })
  .describe("The fields to set. A state without a notification starts from the defaults.")
  // A JSON Schema lists the add and update shape once under this ID.
  .meta({ id: "notification" });
export type WorkflowStateNotificationEdit = z.infer<typeof workflowStateNotificationEditSchema>;

const stateFields = {
  label: state.label.optional(),
  title: clearable(state.title.unwrap()),
  shortLabel: clearable(state.shortLabel.unwrap()),
  tone: clearable(state.tone.unwrap()),
  notification: workflowStateNotificationEditSchema.nullable().optional(),
  studioRole: clearable(state.studioRole.unwrap()),
  historyRoles: clearable(state.historyRoles.unwrap()),
  historyLatest: clearable(state.historyLatest.unwrap()),
  mergeDetection: clearable(state.mergeDetection.unwrap()),
};

export const editWorkflowStatesInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  ...batchFields(
    z.strictObject({ ...stateFields, id: workflowIdSchema.optional(), label: state.label }),
    z.strictObject({ ...stateFields, id: workflowIdSchema }),
  ),
  order: z
    .array(workflowIdSchema)
    .optional()
    .describe("Every state except open and closed, once, in column order."),
});
export type EditWorkflowStatesInput = z.infer<typeof editWorkflowStatesInputSchema>;

const event = workflowEventDefinitionSchema.shape;

const transitionFields = {
  label: clearable(event.label.unwrap()),
  from: event.from.optional(),
  guards: event.guards.optional(),
  outcomes: event.outcomes.optional(),
  effects: clearable(event.effects.unwrap()),
  agent: clearable(event.agent.unwrap()),
};

export const editWorkflowTransitionsInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  ...batchFields(
    z.strictObject({
      ...transitionFields,
      id: workflowIdSchema.optional(),
      from: event.from,
      outcomes: event.outcomes,
    }),
    z.strictObject({ ...transitionFields, id: workflowIdSchema }),
  ),
});
export type EditWorkflowTransitionsInput = z.infer<typeof editWorkflowTransitionsInputSchema>;

const [eventAction, sessionAction, viewAction] = workflowActionDefinitionSchema.options;
const action = eventAction.shape;

export const workflowButtonKindSchema = z.enum(["event", "session", "view", "approval"]);

const buttonFields = {
  label: action.label.optional(),
  labels: clearable(action.labels.unwrap()),
  description: clearable(action.description.unwrap()),
  stepId: clearable(action.stepId.unwrap()),
  availableWhen: action.availableWhen.optional(),
  surfaces: clearable(action.surfaces.unwrap()),
  emphasis: clearable(action.emphasis.unwrap()),
  icon: clearable(action.icon.unwrap()),
  studioLabel: clearable(action.studioLabel.unwrap()),
  eventId: clearable(action.eventId).describe("Event and session buttons."),
  launchActionIds: clearable(sessionAction.shape.launchActionIds).describe(
    "Event and session buttons. A session button needs one or more.",
  ),
  target: clearable(viewAction.shape.target.unwrap()).describe("View buttons."),
};

export const editWorkflowButtonsInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  ...batchFields(
    z.strictObject({
      ...buttonFields,
      id: workflowIdSchema.optional(),
      label: action.label,
      kind: workflowButtonKindSchema,
    }),
    z.strictObject({
      ...buttonFields,
      id: workflowIdSchema,
      kind: workflowButtonKindSchema
        .optional()
        .describe("Converts the button. Shared fields stay."),
    }),
  ),
  actionOrder: z.array(workflowActionRuleSchema).optional().describe("Replaces all order rules."),
  actionPriority: z
    .array(workflowActionRuleSchema)
    .optional()
    .describe("Replaces all priority rules."),
});
export type EditWorkflowButtonsInput = z.infer<typeof editWorkflowButtonsInputSchema>;

const step = workflowAgentStepDefinitionSchema.shape;
const launch = workflowLaunchActionDefinitionSchema.shape;

const stepFields = {
  label: step.label.optional(),
  inputs: step.inputs.optional(),
  outputs: step.outputs.optional(),
  requiredWhen: step.requiredWhen.optional(),
  availableWhen: step.availableWhen.optional(),
  completedWhen: step.completedWhen.optional(),
  roleId: step.roleId
    .optional()
    .describe("Agent steps. A catalog role. The workflow binds it if needed."),
  startEventId: clearable(step.startEventId.unwrap()).describe("Agent steps."),
};

const launchFields = {
  label: launch.label.optional(),
  startModes: launch.startModes.optional(),
  defaultStartMode: launch.defaultStartMode.optional(),
  template: launch.template.optional(),
  selectWhen: clearable(launch.selectWhen.unwrap()),
  context: clearable(launch.context.unwrap()),
  targetBranch: clearable(launch.targetBranch.unwrap()),
  requiresWorktree: clearable(launch.requiresWorktree.unwrap()),
  surface: clearable(launch.surface.unwrap()),
  showWhen: clearable(launch.showWhen.unwrap()),
  description: clearable(launch.description.unwrap()),
  goal: clearable(launch.goal.unwrap()),
};

export const editWorkflowLaunchActionsSchema = z
  .strictObject({
    ...batchFields(
      z.strictObject({
        ...launchFields,
        stepId: workflowIdSchema.describe("An agent step."),
        id: workflowIdSchema.optional(),
        label: launch.label,
      }),
      z.strictObject({ ...launchFields, id: workflowIdSchema }),
    ),
    order: z
      .array(
        z.strictObject({
          stepId: workflowIdSchema,
          order: z.array(workflowIdSchema).describe("Every launch action of the step, once."),
        }),
      )
      .optional(),
  })
  .describe(
    "Applies after the steps. A new launch action gets its own kickoff prompt. A new label also renames a prompt that only it uses.",
  );

export const editWorkflowStepsInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  ...batchFields(
    z.strictObject({
      ...stepFields,
      id: workflowIdSchema.optional(),
      label: step.label,
      kind: z
        .enum(["human", "agent"])
        .describe("An agent step needs roleId. It gets a launch action with a kickoff prompt."),
    }),
    z.strictObject({ ...stepFields, id: workflowIdSchema }),
  ),
  order: z.array(workflowIdSchema).optional().describe("Every step, once."),
  launchActions: editWorkflowLaunchActionsSchema.optional(),
  launchOrder: z
    .array(workflowLaunchOrderRuleSchema)
    .optional()
    .describe("Replaces all launch order rules."),
});
export type EditWorkflowStepsInput = z.infer<typeof editWorkflowStepsInputSchema>;

const documentArtifact = workflowArtifactDefinitionSchema.options[0].shape;
const verdict = workflowArtifactVerdictSchema.shape;

const artifactFields = {
  label: documentArtifact.label.optional(),
  shortLabel: clearable(documentArtifact.shortLabel.unwrap()),
  saveEventId: clearable(documentArtifact.saveEventId.unwrap()).describe("Documents only."),
  placeholder: clearable(documentArtifact.placeholder.unwrap()).describe("Documents only."),
};

const verdictFields = {
  label: verdict.label.optional(),
  passes: verdict.passes.optional(),
  eventId: verdict.eventId.optional(),
};

export const editWorkflowVerdictsSchema = z
  .strictObject({
    add: z
      .array(
        z.strictObject({
          ...verdictFields,
          artifactId: workflowIdSchema,
          id: workflowIdSchema.optional(),
          eventId: verdict.eventId
            .optional()
            .describe("Omit to give the verdict a new transition."),
        }),
      )
      .optional(),
    update: z
      .array(
        z.strictObject({ ...verdictFields, artifactId: workflowIdSchema, id: workflowIdSchema }),
      )
      .optional(),
    rename: z
      .array(
        z.strictObject({
          artifactId: workflowIdSchema,
          from: workflowIdSchema,
          to: workflowIdSchema,
        }),
      )
      .optional(),
    remove: z
      .array(z.strictObject({ artifactId: workflowIdSchema, id: workflowIdSchema }))
      .optional(),
  })
  .describe("The verdicts of reviews. They apply after the artifacts.");

export const editWorkflowArtifactsInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  ...batchFields(
    z.strictObject({
      ...artifactFields,
      id: workflowIdSchema.optional(),
      label: documentArtifact.label,
      kind: z
        .enum(["document", "review"])
        .describe("A review starts with one passing verdict and its own transition."),
    }),
    z.strictObject({ ...artifactFields, id: workflowIdSchema }),
  ),
  verdicts: editWorkflowVerdictsSchema.optional(),
});
export type EditWorkflowArtifactsInput = z.infer<typeof editWorkflowArtifactsInputSchema>;

const role = workflowRoleDefinitionSchema.shape;

export const editWorkflowRolesInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  bind: z
    .array(
      z.strictObject({
        roleId: role.id.describe("A role of the host catalog."),
        writes: role.writes.optional(),
        defaultArtifact: role.defaultArtifact,
      }),
    )
    .optional(),
  update: z
    .array(
      z.strictObject({
        roleId: role.id,
        writes: role.writes.optional(),
        defaultArtifact: clearable(role.defaultArtifact.unwrap()),
      }),
    )
    .optional(),
  rename: z
    .array(renameSchema)
    .optional()
    .describe("Swaps a bound role for another catalog role in every reference."),
  unbind: z.array(workflowIdSchema).optional(),
});
export type EditWorkflowRolesInput = z.infer<typeof editWorkflowRolesInputSchema>;

const signal = workflowSignalDefinitionSchema.shape;
const automation = workflowAutomationDefinitionSchema.shape;

const signalFields = {
  label: signal.label.optional(),
  description: signal.description.optional(),
  automations: signal.automations.optional(),
};

const automationFields = {
  label: automation.label.optional(),
  description: automation.description.optional(),
  launchActionId: automation.launchActionId.optional(),
  startMode: clearable(automation.startMode.unwrap()),
};

export const editWorkflowAutopilotInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  signals: z
    .strictObject(
      batchFields(
        z.strictObject({ ...signalFields, id: workflowIdSchema.optional(), label: signal.label }),
        z.strictObject({ ...signalFields, id: workflowIdSchema }),
      ),
    )
    .optional(),
  automations: z
    .strictObject(
      batchFields(
        z.strictObject({
          ...automationFields,
          id: workflowIdSchema.optional(),
          label: automation.label,
        }),
        z.strictObject({ ...automationFields, id: workflowIdSchema }),
      ),
    )
    .optional(),
});
export type EditWorkflowAutopilotInput = z.infer<typeof editWorkflowAutopilotInputSchema>;

const issueType = workflowIssueTypeDefinitionSchema.shape;

export const updateWorkflowInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  name: z.string().optional(),
  newWorkflowId: workflowIdSchema.optional().describe("Only before the first publish."),
  issueTypes: z
    .strictObject({
      enable: z.array(issueTypeSchema).optional(),
      disable: z.array(issueTypeSchema).optional(),
      update: z
        .array(
          z.strictObject({
            id: issueTypeSchema,
            label: issueType.label.optional(),
            description: clearable(issueType.description.unwrap()),
            guidance: clearable(issueType.guidance.unwrap()),
            icon: clearable(issueType.icon.unwrap()),
          }),
        )
        .optional(),
    })
    .optional()
    .describe("Applies enable, then disable, then update."),
  defaultIssueType: issueTypeSchema
    .nullable()
    .optional()
    .describe("An enabled issue type. null: the first enabled type."),
  pullRequestRoles: z
    .array(workflowIdSchema)
    .optional()
    .describe("Bound roles that may create the pull request. Empty: every role."),
});
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowInputSchema>;

export const editWorkflowPromptInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  operation: z.enum(["add", "update", "remove"]),
  promptId: workflowIdSchema
    .optional()
    .describe(
      "Required for update and remove. For add, a base prompt ID adds the built-in prompt; a message prompt ID starts with `messages.`.",
    ),
  newPromptId: workflowIdSchema
    .optional()
    .describe("Update only. Renames a non-base prompt in every launch action."),
  label: workflowPromptSchema.shape.label.optional(),
  description: workflowPromptSchema.shape.description.optional(),
  purpose: workflowPromptPurposeSchema.optional(),
  requiredPlaceholders: z.array(agentPromptPlaceholderSchema).nullable().optional(),
  template: z.string().optional().describe("The full template."),
  replace: z
    .strictObject({
      find: z.string().min(1).describe("Text that occurs once in the template."),
      with: z.string(),
    })
    .optional()
    .describe("Update only. Replaces one exact text in the template."),
});
export type EditWorkflowPromptInput = z.infer<typeof editWorkflowPromptInputSchema>;

/** What a batch changed, by element reference, such as `{ part: "states", id: "review" }`. */
export const workflowDraftEditSummarySchema = z.strictObject({
  added: z
    .array(workflowElementReferenceSchema)
    .describe("Created elements, with the linked elements they need."),
  updated: z.array(workflowElementReferenceSchema),
  renamed: z.array(
    z.strictObject({ from: workflowElementReferenceSchema, to: workflowElementReferenceSchema }),
  ),
  removed: z
    .array(workflowElementReferenceSchema)
    .describe("Removed elements, with the linked elements they took."),
  reordered: z
    .array(workflowComparisonPartSchema)
    .describe(
      "The parts with a new item order, such as the board order or the launches of a step.",
    ),
});
export type WorkflowDraftEditSummary = z.infer<typeof workflowDraftEditSummarySchema>;

const problemsField = z
  .array(workflowProblemSchema)
  .describe("The current problems of the draft. Only errors block publication.");

export const workflowDraftEditResultSchema = workflowDraftEditSummarySchema.extend({
  workflowId: workflowIdSchema,
  problems: problemsField,
});
export type WorkflowDraftEditResult = z.infer<typeof workflowDraftEditResultSchema>;

export const workflowMetadataEditSummarySchema = z.strictObject({
  workflowId: workflowIdSchema,
  previousWorkflowId: workflowIdSchema.optional(),
  name: z.string(),
  issueTypes: z.array(workflowIssueTypeDefinitionSchema),
  defaultIssueType: issueTypeSchema.optional(),
  pullRequestRoles: z.array(workflowIdSchema),
});
export type WorkflowMetadataEditSummary = z.infer<typeof workflowMetadataEditSummarySchema>;

export const updateWorkflowResultSchema = workflowMetadataEditSummarySchema.extend({
  problems: problemsField,
});
export type UpdateWorkflowResult = z.infer<typeof updateWorkflowResultSchema>;

export const workflowPromptSummarySchema = workflowPromptSchema.omit({ template: true });
export type WorkflowPromptSummary = z.infer<typeof workflowPromptSummarySchema>;

export const workflowPromptEditSummarySchema = z.strictObject({
  outcome: z.enum(["added", "updated", "removed"]),
  promptId: workflowIdSchema,
  previousPromptId: workflowIdSchema.optional(),
  prompt: workflowPromptSummarySchema.optional().describe("Absent after a removal."),
});
export type WorkflowPromptEditSummary = z.infer<typeof workflowPromptEditSummarySchema>;

export const editWorkflowPromptResultSchema = workflowPromptEditSummarySchema.extend({
  workflowId: workflowIdSchema,
  problems: problemsField,
});
export type EditWorkflowPromptResult = z.infer<typeof editWorkflowPromptResultSchema>;
