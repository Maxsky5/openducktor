import { z } from "zod";
import { odtCallerIdSchema } from "./odt-browser-tool-schemas";
import { ODT_MCP_BRIDGE_VERSION } from "./odt-mcp-schemas";
import { ODT_WORKFLOWS_MCP_SERVER_NAME } from "./odt-tool-names";
import { knownRuntimeKindSchema } from "./runtime-kind-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";
import { workflowSourceSchema } from "./workflow-library-schemas";

/** The `HostValidationError.details.reason` of a draft save that read an older draft. */
export const WORKFLOW_DRAFT_STALE_REASON = "workflow_draft_stale" as const;

/** The `HostValidationError.details.reason` of a workflow ID that the host does not have. */
export const WORKFLOW_NOT_FOUND_REASON = "workflow_not_found" as const;

export const workflowDraftStaleDetailsSchema = z.strictObject({
  reason: z.literal(WORKFLOW_DRAFT_STALE_REASON),
  currentDraftUpdatedAtMs: z.number().int().nonnegative().nullable(),
});
export type WorkflowDraftStaleDetails = z.infer<typeof workflowDraftStaleDetailsSchema>;

export const workflowNotFoundDetailsSchema = z.strictObject({
  reason: z.literal(WORKFLOW_NOT_FOUND_REASON),
});
export type WorkflowNotFoundDetails = z.infer<typeof workflowNotFoundDetailsSchema>;

/** The name under which runtimes register the MCP server of the Workflow designer role. */
export { ODT_WORKFLOWS_MCP_SERVER_NAME };

/**
 * The environment variable that selects the server of an `@openducktor/mcp` process. The
 * `workflows` value serves only the Workflow designer tools. Without it, the process serves
 * `openducktor`.
 */
export const ODT_MCP_SERVER_MODE_ENV = "ODT_MCP_SERVER_MODE" as const;
export const ODT_MCP_WORKFLOWS_SERVER_MODE = "workflows" as const;

/** The workflow that is open in the editor when the user sends a Workflow designer message. */
export const workflowEditorChatContextSchema = z.strictObject({
  workflowId: workflowIdSchema,
  name: z.string(),
  source: workflowSourceSchema,
  hasDraft: z.boolean(),
  /** The published version that the editor shows, or null for the draft or the built-in workflow. */
  version: z.number().int().positive().nullable(),
});
export type WorkflowEditorChatContext = z.infer<typeof workflowEditorChatContextSchema>;

/**
 * The open tag of the context block. Runtime history keeps the block, so version 1 is a durable
 * format: a later format needs a new version, and the version 1 reader stays.
 */
const WORKFLOW_CONTEXT_OPEN_TAG = '<openducktor_workflow_context version="1">';
const WORKFLOW_CONTEXT_CLOSE_TAG = "</openducktor_workflow_context>";
const WORKFLOW_CONTEXT_SEPARATOR = "\n\n";

/** Adds the open workflow context after the text of a user message. */
export const appendWorkflowEditorContext = (
  text: string,
  context: WorkflowEditorChatContext,
): string =>
  `${text}${WORKFLOW_CONTEXT_SEPARATOR}${WORKFLOW_CONTEXT_OPEN_TAG}${JSON.stringify(
    workflowEditorChatContextSchema.parse(context),
  )}${WORKFLOW_CONTEXT_CLOSE_TAG}`;

export type WorkflowEditorContextSplit = {
  readonly text: string;
  readonly context: WorkflowEditorChatContext | null;
};

/**
 * Splits a valid trailing open workflow context block from the text of a user message. Text
 * without a valid trailing block stays unchanged.
 */
export const splitWorkflowEditorContext = (text: string): WorkflowEditorContextSplit => {
  const trimmedEnd = text.trimEnd();
  if (!trimmedEnd.endsWith(WORKFLOW_CONTEXT_CLOSE_TAG)) return { text, context: null };
  const openIndex = trimmedEnd.lastIndexOf(WORKFLOW_CONTEXT_OPEN_TAG);
  if (openIndex < 0) return { text, context: null };
  const json = trimmedEnd.slice(
    openIndex + WORKFLOW_CONTEXT_OPEN_TAG.length,
    trimmedEnd.length - WORKFLOW_CONTEXT_CLOSE_TAG.length,
  );
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { text, context: null };
  }
  const parsed = workflowEditorChatContextSchema.safeParse(value);
  if (!parsed.success) return { text, context: null };
  return { text: trimmedEnd.slice(0, openIndex).trimEnd(), context: parsed.data };
};

/** The text of a user message without a valid trailing open workflow context block. */
export const stripWorkflowEditorContext = (text: string): string =>
  splitWorkflowEditorContext(text).text;

/** The bridge command that the `openducktor_workflows` server calls before it starts. */
export const ODT_WORKFLOWS_MCP_READY_COMMAND = "odt_workflows_mcp_ready" as const;

/** The ready body is empty. The ready call does not tell the host that the server started. */
export const odtWorkflowsHostBridgeReadyInputSchema = z.strictObject({});
export type OdtWorkflowsHostBridgeReadyInput = z.infer<
  typeof odtWorkflowsHostBridgeReadyInputSchema
>;

/**
 * The bridge command that the `openducktor_workflows` server calls after the runtime finished the
 * MCP initialization with it.
 */
export const ODT_WORKFLOWS_MCP_CONNECTED_COMMAND = "odt_workflows_mcp_connected" as const;

/**
 * The connected body: the caller binding in the process environment. Only a runtime that names
 * the caller with a binding (Antigravity) sends it, so the host knows that the server of that
 * session activation is connected.
 */
export const odtWorkflowsMcpConnectedInputSchema = z.strictObject({
  caller: z.strictObject({ runtime: knownRuntimeKindSchema, callerBindingId: odtCallerIdSchema }),
});
export type OdtWorkflowsMcpConnectedInput = z.infer<typeof odtWorkflowsMcpConnectedInputSchema>;

export const odtWorkflowsHostBridgeReadySchema = z.strictObject({
  bridgeVersion: z.literal(ODT_MCP_BRIDGE_VERSION),
  toolNames: z.array(z.string().trim().min(1)).min(1),
});
export type OdtWorkflowsHostBridgeReady = z.infer<typeof odtWorkflowsHostBridgeReadySchema>;
