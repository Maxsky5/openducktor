import { z } from "zod";
import { agentPromptPlaceholderSchema } from "./prompt-schemas";
import {
  workflowDraftComparisonSchema,
  workflowSimulationResultSchema,
  workflowSimulationTaskSchema,
} from "./workflow-check-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";
import {
  editWorkflowArtifactsInputSchema,
  editWorkflowAutopilotInputSchema,
  editWorkflowButtonsInputSchema,
  editWorkflowPromptInputSchema,
  editWorkflowPromptResultSchema,
  editWorkflowRolesInputSchema,
  editWorkflowStatesInputSchema,
  editWorkflowStepsInputSchema,
  editWorkflowTransitionsInputSchema,
  updateWorkflowInputSchema,
  updateWorkflowResultSchema,
  WORKFLOW_DRAFT_BATCH_RULES,
  workflowDraftEditResultSchema,
} from "./workflow-designer-edit-tool-schemas";
import {
  type WorkflowAvailability,
  workflowAvailabilitySchema,
  workflowDocumentDefinitionSchema,
  workflowLibraryEntrySchema,
  workflowLibraryInputSchemas,
  workflowPromptSchema,
  workflowProblemSchema,
  workflowRoleImpactSchema,
  workflowRoleInputSchema,
  workflowSourceSchema,
  workflowTaskMoveGroupsSchema,
  workflowVersionSummarySchema,
} from "./workflow-library-schemas";

const versionInputSchema = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("A published version. Default: the draft, else the latest version.");

const problemsSchema = z.array(workflowProblemSchema);

const workflowPromptSummarySchema = workflowPromptSchema.omit({ template: true });

const roleFields = workflowRoleInputSchema.shape;

/** A shared workflow role as the tools show it: the role input with its source. */
const workflowDesignerRoleSchema = workflowRoleInputSchema.extend({
  source: workflowSourceSchema,
});

const roleSaveResultSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("saved"), role: workflowRoleInputSchema }),
  z.strictObject({ outcome: z.literal("problems"), problems: problemsSchema }),
]);

const roleIdInputSchema = z.strictObject({ roleId: workflowIdSchema });

const workflowIdInputSchema = z.strictObject({ workflowId: workflowIdSchema });

/**
 * What a tool can do without the user:
 * - `read` changes nothing.
 * - `draft` changes a draft or creates a role, without approval.
 * - `approval` asks the user for approval in every runtime.
 */
export type OdtWorkflowDesignerToolAccess = "read" | "draft" | "approval";

/**
 * The host handlers of a tool: `workflow` acts on one whole workflow, `edit` changes one part of
 * a draft, and `role` reads or changes a shared role.
 */
export type OdtWorkflowDesignerToolGroup = "workflow" | "edit" | "role";

type OdtWorkflowDesignerTool = {
  readonly access: OdtWorkflowDesignerToolAccess;
  readonly group: OdtWorkflowDesignerToolGroup;
  /** The MCP listing sends this description to the model. */
  readonly description: string;
  /** The tool input without `workspaceId` and `caller`, which the bridge adds. */
  readonly input: z.ZodObject;
  readonly result: z.ZodType;
};

/**
 * The tools of the `openducktor_workflows` server, in listing order. Every tool list, type, and
 * check of the server comes from this record.
 */
export const ODT_WORKFLOW_DESIGNER_TOOLS = {
  odt_list_workflows: {
    access: "read",
    group: "workflow",
    description: "List the workflows, shared roles, default workflow, and workspaces.",
    input: z.strictObject({}),
    result: z.strictObject({
      workflows: z.array(workflowLibraryEntrySchema),
      roles: z.array(
        z.strictObject({
          id: workflowIdSchema,
          label: z.string(),
          source: workflowSourceSchema,
          workspaceAccess: roleFields.workspaceAccess,
          /** The workflows whose draft or latest version binds the role. */
          workflowIds: z.array(workflowIdSchema),
        }),
      ),
      defaultWorkflowId: workflowIdSchema,
      workspaces: z.array(z.strictObject({ workspaceId: z.string().min(1), name: z.string() })),
    }),
  },
  odt_read_workflow: {
    access: "read",
    group: "workflow",
    description: "Read the definition, prompt list, and problems of a workflow.",
    input: z.strictObject({ workflowId: workflowIdSchema, version: versionInputSchema }),
    result: z.strictObject({
      workflowId: workflowIdSchema,
      name: z.string(),
      source: workflowSourceSchema,
      /** A draft, or a fixed document: a published version or the built-in workflow. */
      kind: z.enum(["draft", "version"]),
      /** The version that the result shows. Null for a draft and for the built-in workflow. */
      version: z.number().int().positive().nullable(),
      latestVersion: z.number().int().positive().nullable(),
      hasDraft: z.boolean(),
      /** The published versions of a custom workflow. */
      versions: z.array(workflowVersionSummarySchema),
      definition: workflowDocumentDefinitionSchema,
      prompts: z.array(workflowPromptSummarySchema),
      problems: problemsSchema,
    }),
  },
  odt_read_workflow_prompt: {
    access: "read",
    group: "workflow",
    description: "Read one prompt with its full template and the placeholders it can use.",
    input: z.strictObject({
      workflowId: workflowIdSchema,
      promptId: workflowIdSchema,
      version: versionInputSchema,
    }),
    result: z.strictObject({
      workflowId: workflowIdSchema,
      /** The version of the prompt. Null for a draft and for the built-in workflow. */
      version: z.number().int().positive().nullable(),
      prompt: workflowPromptSchema,
      /** The placeholders that the template can use. */
      placeholders: z.array(agentPromptPlaceholderSchema),
    }),
  },
  odt_simulate_workflow_task: {
    access: "read",
    group: "workflow",
    description:
      "Run a task through a workflow without saving. Give button clicks, agent events, and artifact saves in order. Each result shows the state, buttons, launches, and artifacts.",
    input: workflowSimulationTaskSchema.extend({
      workflowId: workflowIdSchema,
      version: versionInputSchema,
    }),
    result: workflowSimulationResultSchema,
  },
  odt_compare_workflow_draft: {
    access: "read",
    group: "workflow",
    description:
      "Compare a draft with its latest version. Also lists the draft problems and the open tasks that a publish can move.",
    input: workflowIdInputSchema,
    result: z.strictObject({
      workflowId: workflowIdSchema,
      comparison: workflowDraftComparisonSchema,
      problems: problemsSchema,
      /** The open tasks of older versions by repository, and why a task cannot move. */
      taskMoves: workflowTaskMoveGroupsSchema,
    }),
  },
  odt_read_role: {
    access: "read",
    group: "role",
    description:
      "Read a shared role: its instructions, the workflows that bind it, and its live impact.",
    input: roleIdInputSchema,
    result: z.strictObject({
      role: workflowDesignerRoleSchema,
      /** The workflows whose draft or latest version binds the role. */
      workflowIds: z.array(workflowIdSchema),
      impact: workflowRoleImpactSchema,
    }),
  },
  odt_create_workflow: {
    access: "draft",
    group: "workflow",
    description: "Create a custom workflow draft. Give a name, or from to copy a workflow.",
    input: z
      .strictObject({
        name: z.string().trim().min(1).optional(),
        from: workflowIdSchema
          .optional()
          .describe("The workflow to copy. Omit to start with the core states only."),
      })
      .refine(
        (
          input,
        ): input is
          | { name: string; from?: string | undefined }
          | { name?: string | undefined; from: string } =>
          input.name !== undefined || input.from !== undefined,
        {
          message: "Give a name for a new workflow, or a source workflow ID in from to copy it.",
          path: ["name"],
        },
      ),
    result: z.strictObject({
      workflowId: workflowIdSchema,
      name: z.string(),
      problems: problemsSchema,
    }),
  },
  odt_update_workflow: {
    access: "draft",
    group: "edit",
    description:
      "Change the name, ID, issue types, default issue type, or pull request roles of a draft.",
    input: updateWorkflowInputSchema,
    result: updateWorkflowResultSchema,
  },
  odt_discard_workflow_draft: {
    access: "draft",
    group: "workflow",
    description:
      "Discard the draft of a custom workflow. A workflow that has no published version is deleted.",
    input: workflowIdInputSchema,
    result: z.strictObject({
      workflowId: workflowIdSchema,
      /** `kept`: the workflow went back to its latest version. `deleted`: it had no version. */
      outcome: z.enum(["kept", "deleted"]),
    }),
  },
  odt_edit_workflow_states: {
    access: "draft",
    group: "edit",
    description: `Edit the states (board lanes) of a draft. Removing a state removes the transitions that only it uses. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowStatesInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_transitions: {
    access: "draft",
    group: "edit",
    description: `Edit the transitions of a draft. Removing a transition removes its event buttons. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowTransitionsInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_buttons: {
    access: "draft",
    group: "edit",
    description: `Edit the buttons of a draft and replace its order and priority rules. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowButtonsInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_steps: {
    access: "draft",
    group: "edit",
    description: `Edit the steps and launch actions of a draft and replace its launch order rules. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowStepsInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_artifacts: {
    access: "draft",
    group: "edit",
    description: `Edit the artifacts of a draft and the verdicts of its reviews. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowArtifactsInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_roles: {
    access: "draft",
    group: "edit",
    description:
      "Bind, update, swap, and unbind the catalog roles of a draft, with the artifacts each role writes. One atomic batch: bind, update, rename, then unbind.",
    input: editWorkflowRolesInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_autopilot: {
    access: "draft",
    group: "edit",
    description: `Edit the Autopilot signals and automations of a draft. Automations apply before signals. ${WORKFLOW_DRAFT_BATCH_RULES}`,
    input: editWorkflowAutopilotInputSchema,
    result: workflowDraftEditResultSchema,
  },
  odt_edit_workflow_prompt: {
    access: "draft",
    group: "edit",
    description: "Add, update, rename, or remove one prompt of a draft.",
    input: editWorkflowPromptInputSchema,
    result: editWorkflowPromptResultSchema,
  },
  odt_create_role: {
    access: "draft",
    group: "role",
    description: "Create a custom shared role.",
    input: workflowRoleInputSchema.extend({
      id: workflowIdSchema.optional().describe("Omit to make the ID from the label."),
    }),
    result: roleSaveResultSchema,
  },
  odt_publish_workflow: {
    access: "approval",
    group: "workflow",
    description:
      "Publish the draft as the next version and move the given open tasks to it. Call odt_compare_workflow_draft first.",
    input: z.strictObject({
      workflowId: workflowIdSchema,
      moveTasks: workflowLibraryInputSchemas.workflow_publish.shape.moveTasks
        .optional()
        .describe("Open tasks of older versions to move. Omit to move none."),
    }),
    result: z.discriminatedUnion("outcome", [
      z.strictObject({
        outcome: z.literal("published"),
        version: z.number().int().positive(),
        movedCount: z.number().int().nonnegative(),
      }),
      z.strictObject({ outcome: z.literal("problems"), problems: problemsSchema }),
    ]),
  },
  odt_delete_workflow: {
    access: "approval",
    group: "workflow",
    description: "Delete a custom workflow that has no open tasks and is not the default.",
    input: workflowIdInputSchema,
    result: z.strictObject({
      workflowId: workflowIdSchema,
      outcome: z.literal("deleted"),
    }),
  },
  odt_set_workflow_availability: {
    access: "approval",
    group: "workflow",
    description: "Set the workspaces that can use a workflow, make it the default, or both.",
    input: z
      .strictObject({
        workflowId: workflowIdSchema,
        availability: workflowAvailabilitySchema.optional(),
        makeDefault: z.boolean().optional().describe("Make it the host default."),
      })
      .refine(
        (
          input,
        ): input is
          | {
              workflowId: string;
              availability: WorkflowAvailability;
              makeDefault?: boolean | undefined;
            }
          | {
              workflowId: string;
              availability?: WorkflowAvailability | undefined;
              makeDefault: true;
            } => input.availability !== undefined || input.makeDefault === true,
        {
          message: "Give availability, or makeDefault: true, or both.",
          path: ["availability"],
        },
      ),
    result: z.strictObject({
      workflowId: workflowIdSchema,
      availability: workflowAvailabilitySchema,
      isDefault: z.boolean(),
    }),
  },
  odt_update_role: {
    access: "approval",
    group: "role",
    description:
      "Change a custom shared role. Every workflow that uses it gets the change at once.",
    input: z
      .strictObject({
        roleId: workflowIdSchema,
        label: roleFields.label.optional(),
        workspaceAccess: roleFields.workspaceAccess.optional(),
        tools: roleFields.tools.optional(),
        runtimeScopes: roleFields.runtimeScopes.optional(),
        instructions: roleFields.instructions.optional(),
        icon: roleFields.icon.unwrap().nullable().optional().describe("null clears it."),
        defaultPanel: roleFields.defaultPanel
          .unwrap()
          .nullable()
          .optional()
          .describe("null clears it."),
      })
      .refine(
        ({ roleId: _roleId, ...fields }) =>
          Object.values(fields).some((value) => value !== undefined),
        { message: "Give at least one role field to change.", path: ["roleId"] },
      ),
    result: roleSaveResultSchema,
  },
  odt_delete_role: {
    access: "approval",
    group: "role",
    description: "Delete a custom shared role that no workflow binds.",
    input: roleIdInputSchema,
    result: z.strictObject({ roleId: workflowIdSchema, outcome: z.literal("deleted") }),
  },
} as const satisfies Record<string, OdtWorkflowDesignerTool>;

type Tools = typeof ODT_WORKFLOW_DESIGNER_TOOLS;
export type OdtWorkflowDesignerToolName = keyof Tools;

export type OdtWorkflowDesignerToolInputs = {
  [Name in OdtWorkflowDesignerToolName]: z.output<Tools[Name]["input"]>;
};
export type OdtWorkflowDesignerToolResults = {
  [Name in OdtWorkflowDesignerToolName]: z.input<Tools[Name]["result"]>;
};

/** The input and result schema of each tool. */
type OdtWorkflowDesignerToolSchemas = {
  readonly [Name in OdtWorkflowDesignerToolName]: {
    readonly input: z.ZodType<OdtWorkflowDesignerToolInputs[Name]>;
    readonly result: z.ZodType<OdtWorkflowDesignerToolResults[Name]>;
  };
};

/** The tool schemas, typed so that a schema lookup by a generic tool name keeps its type. */
export const ODT_WORKFLOW_DESIGNER_TOOL_SCHEMAS: OdtWorkflowDesignerToolSchemas =
  ODT_WORKFLOW_DESIGNER_TOOLS;

type ToolNameWith<
  Field extends "access" | "group",
  Value extends OdtWorkflowDesignerTool[Field],
> = {
  [Name in OdtWorkflowDesignerToolName]: Tools[Name][Field] extends Value ? Name : never;
}[OdtWorkflowDesignerToolName];

export type OdtWorkflowDesignerApprovalToolName = ToolNameWith<"access", "approval">;
export type OdtWorkflowDesignerReadOnlyToolName = ToolNameWith<"access", "read">;
export type OdtWorkflowDesignerGroupToolName<Group extends OdtWorkflowDesignerToolGroup> =
  ToolNameWith<"group", Group>;

// SAFETY: the keys of `ODT_WORKFLOW_DESIGNER_TOOLS` are exactly the tool names.
const toolNames = Object.keys(ODT_WORKFLOW_DESIGNER_TOOLS) as OdtWorkflowDesignerToolName[];

/** All tools of the `openducktor_workflows` server, in listing order. */
export const ODT_WORKFLOW_DESIGNER_TOOL_NAMES: readonly OdtWorkflowDesignerToolName[] = toolNames;

const toolNamesWith = <
  Field extends "access" | "group",
  Value extends OdtWorkflowDesignerTool[Field],
>(
  field: Field,
  value: Value,
): readonly ToolNameWith<Field, Value>[] =>
  toolNames.filter((name): name is ToolNameWith<Field, Value> => {
    const tool: OdtWorkflowDesignerTool = ODT_WORKFLOW_DESIGNER_TOOLS[name];
    return tool[field] === value;
  });

export const ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES = toolNamesWith("access", "approval");
export const ODT_WORKFLOW_DESIGNER_EDIT_TOOL_NAMES = toolNamesWith("group", "edit");

export const isOdtWorkflowDesignerToolName = (name: string): name is OdtWorkflowDesignerToolName =>
  Object.hasOwn(ODT_WORKFLOW_DESIGNER_TOOLS, name);

export const isOdtWorkflowDesignerApprovalToolName = (
  name: string,
): name is OdtWorkflowDesignerApprovalToolName =>
  isOdtWorkflowDesignerToolName(name) && ODT_WORKFLOW_DESIGNER_TOOLS[name].access === "approval";

/**
 * The title and the effect of each approval tool, in the words that an approval card and a
 * notification show in place of the native tool ID.
 */
export const ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS = {
  odt_publish_workflow: {
    title: "Publish workflow",
    summary: "The draft becomes the live version. The open tasks in the input move to it.",
  },
  odt_delete_workflow: {
    title: "Delete workflow",
    summary: "This deletes the custom workflow.",
  },
  odt_set_workflow_availability: {
    title: "Change workflow availability",
    summary: "This changes the workspaces that can use the workflow, or the default workflow.",
  },
  odt_update_role: {
    title: "Change shared role",
    summary: "Every workflow that uses this role gets the change at once.",
  },
  odt_delete_role: {
    title: "Delete shared role",
    summary: "This deletes the custom shared role.",
  },
} as const satisfies Record<
  OdtWorkflowDesignerApprovalToolName,
  { readonly title: string; readonly summary: string }
>;

export const isOdtWorkflowDesignerReadOnlyToolName = (
  name: string,
): name is OdtWorkflowDesignerReadOnlyToolName =>
  isOdtWorkflowDesignerToolName(name) && ODT_WORKFLOW_DESIGNER_TOOLS[name].access === "read";
