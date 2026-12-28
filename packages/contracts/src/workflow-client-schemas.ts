import { repositoryWorkflowSourceSchema } from "./runner-id-schemas";
import { z } from "zod";
import { workflowIdSchema } from "./workflow-condition-schemas";
import { agentRoleDefinitionSchema, workflowDefinitionSchema } from "./workflow-definition-schemas";
import { workflowToneSchema } from "./workflow-display-schemas";
import { agentPromptPlaceholderSchema } from "./prompt-schemas";

import { workflowReferenceSchema } from "./workflow-reference-schemas";
export { workflowReferenceSchema, type WorkflowReference } from "./workflow-reference-schemas";

/** The order of tasks in one board column. */
export const boardTaskOrderSchema = z.enum(["priority_then_created", "updated"]);
export type BoardTaskOrder = z.infer<typeof boardTaskOrderSchema>;

/** A board column. The host resolves its metadata from the workflows that use the state. */
const sharedBoardStateSchema = z.strictObject({
  id: workflowIdSchema,
  label: z.string(),
  title: z.string(),
  shortLabel: z.string(),
  tone: workflowToneSchema,
  taskOrder: boardTaskOrderSchema,
});
export type SharedBoardState = z.infer<typeof sharedBoardStateSchema>;
export const workflowBoardDefinitionSchema = z.strictObject({
  states: z.array(sharedBoardStateSchema),
});
export type WorkflowBoardDefinition = z.infer<typeof workflowBoardDefinitionSchema>;

const workflowPromptTemplateSchema = z.strictObject({
  id: workflowIdSchema,
  purpose: z.enum(["system", "kickoff", "message", "permission", "goal"]),
  builtinVersion: z.number().int().positive(),
  template: z.string(),
  requiredPlaceholders: z.array(agentPromptPlaceholderSchema).optional(),
  label: z.string(),
  description: z.string(),
  /** The roles that use the template. No role marks shared prompt information. */
  roleIds: z.array(workflowIdSchema),
});
export type WorkflowPromptTemplate = z.infer<typeof workflowPromptTemplateSchema>;
/** Where a workflow comes from. Only a repository workflow has an origin. */
export const workflowOriginSchema = z.strictObject({
  kind: z.literal("repository"),
  /** The workspace whose checkout shares the workflow file. */
  workspaceId: z.string().min(1),
  /** The workflow ID that the file declares. */
  authoredWorkflowId: z.string().min(1),
});
export type WorkflowOrigin = z.infer<typeof workflowOriginSchema>;
/** The definition ID and revision identify the descriptor. */
export const workflowDescriptorSchema = z.strictObject({
  definition: workflowDefinitionSchema,
  templates: z.array(workflowPromptTemplateSchema),
  /**
   * The roles that a repository workflow version bundles. The host role catalog also has the latest
   * definition of each one, so a client that drops this field still compiles the workflow.
   */
  bundledRoles: z.array(agentRoleDefinitionSchema).optional(),
  origin: workflowOriginSchema.optional(),
});
export type WorkflowDescriptor = z.infer<typeof workflowDescriptorSchema>;
/**
 * The full host role catalog, the built-in workflow, the latest version of each published custom
 * workflow, and each version that a task uses. The roles also have the latest definition of each
 * role that a catalog workflow bundles.
 */
export const workflowCatalogSchema = z.strictObject({
  hostInstanceId: z.string().min(1),
  roles: z.array(agentRoleDefinitionSchema),
  workflows: z.array(workflowDescriptorSchema),
});
export type WorkflowCatalog = z.infer<typeof workflowCatalogSchema>;
export const workspaceWorkflowContextSchema = z.strictObject({
  repositoryIssues: z.array(z.string().min(1)).optional(),
  repositorySources: z.record(workflowIdSchema, repositoryWorkflowSourceSchema).optional(),
  hostInstanceId: z.string().min(1),
  board: workflowBoardDefinitionSchema,
  /** Every version that the board or a task of the workspace uses. */
  workflows: z.array(workflowReferenceSchema),
  /** The latest version of each enabled workflow. The default comes first. */
  newTaskWorkflows: z.array(workflowReferenceSchema).min(1),
  /** The default workflow of the workspace. */
  newTaskWorkflow: workflowReferenceSchema,
});
export type WorkspaceWorkflowContext = z.infer<typeof workspaceWorkflowContextSchema>;
