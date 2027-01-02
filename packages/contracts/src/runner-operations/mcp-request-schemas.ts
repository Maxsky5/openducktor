import { z } from "zod";
import {
  isOdtRoutineToolName,
  isOdtSubagentToolName,
  ODT_ROUTINE_CHANGE_TOOL_NAMES,
  ODT_SUBAGENT_TOOL_NAMES,
  ODT_SUBAGENT_CALLER_TASK_TOOLS,
} from "../odt-tool-names";
import { routineApprovalReviewSchema } from "../routine-approval-schemas";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { browserTabOwnerSchema } from "../browser-tab-schemas";
import { draftOwnerFlagSchema } from "../draft-owner-flag";
import { odtCallerIdSchema, odtCallerSchema } from "../odt-browser-tool-schemas";
import {
  odtToolErrorIssueSchema,
  odtToolErrorPayloadSchema,
  type WorkspaceScopedOdtToolName,
} from "../odt-mcp-schemas";
import { isOdtSessionToolName, ODT_SESSION_TOOL_NAMES } from "../odt-session-tool-schemas";
import { runnerIdSchema } from "../runner-id-schemas";
import { knownRuntimeKindSchema } from "../runtime-kind-schemas";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import {
  isOdtWorkflowDesignerToolName,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "../workflow-designer-tools";
import type { RunnerLinkOperationSchema } from "./runner-operation-base";

// The server requests of the MCP host bridge. The runner serves the bridge and knows the live
// sessions; the server knows the saved owners and runs the task and workflow tools.

/**
 * Why the runner stopped the parent walk after the last session of a chain: the session has no
 * parent, it has more than one parent, or its parent is already in the chain.
 */
export const odtCallerChainEndSchema = z.enum(["root", "conflicting_parent_links", "cycle"]);
export type OdtCallerChainEnd = z.infer<typeof odtCallerChainEndSchema>;

/**
 * The calling session of an MCP tool call and its live ancestors, as one runner reads them. The
 * server finds the first saved owner in the chain. `nativeCaller` is the caller that the MCP
 * process sent; the server uses it only in error text and approvals.
 */
export const odtCallerChainSchema = z
  .strictObject({
    runnerId: runnerIdSchema,
    runtimeKind: knownRuntimeKindSchema,
    nativeCaller: odtCallerSchema,
    /** The calling session first, then each parent up to the last one that the runner knows. */
    sessionChain: z.array(odtCallerIdSchema).min(1),
    end: odtCallerChainEndSchema,
  })
  .refine((chain) => chain.nativeCaller.runtime === chain.runtimeKind, {
    message: "The native caller must use the runtime kind of the chain.",
    path: ["nativeCaller", "runtime"],
  });
export type OdtCallerChain = z.infer<typeof odtCallerChainSchema>;

/**
 * A caller that the runner could not read or resolve. The server fails the call with this error
 * where it checks the caller, so errors of the tool input come first. `issues` lists the caller
 * fields that failed to parse; it is empty when the runner found no session for a valid caller.
 */
export const odtRejectedCallerSchema = z.strictObject({
  rejected: z.strictObject({
    message: z.string(),
    details: z.record(z.string(), z.json()),
    issues: z.array(odtToolErrorIssueSchema),
  }),
});
export type OdtRejectedCaller = z.infer<typeof odtRejectedCallerSchema>;

/** The caller of a forwarded tool call. Null names a user client, which has no session. */
export const odtRequestCallerSchema = z
  .union([odtCallerChainSchema, odtRejectedCallerSchema])
  .nullable();
export type OdtRequestCaller = z.infer<typeof odtRequestCallerSchema>;

const runtimeSessionOwnerFields = {
  delegated: z.literal(true).optional(),
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema,
  externalSessionId: z.string().min(1),
};

/** The saved task or Workspace Session that owns a root runtime session. */
export const runtimeSessionOwnerSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("workspace"),
    ...runtimeSessionOwnerFields,
    sessionId: z.string().min(1),
    archived: z.boolean(),
    /**
     * The saved role snapshot ID, or null without a role. A staged runtime handoff knows only a
     * built-in role ID, from its session scope, and reads null for a user custom role.
     */
    roleSnapshotId: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("task"),
    ...runtimeSessionOwnerFields,
    taskId: z.string().min(1),
    role: z.string().min(1),
  }),
]);
export type RuntimeSessionOwner = z.infer<typeof runtimeSessionOwnerSchema>;

/** The task tools that the runner forwards to the server. */
export const ODT_FORWARDED_TASK_TOOL_NAMES = [
  "odt_create_task",
  "odt_search_tasks",
  "odt_read_task",
  "odt_read_task_assets",
  "odt_read_task_artifacts",
  "odt_set_task_artifact",
  "odt_delete_task_artifact",
  "odt_update_task",
  "odt_apply_workflow_event",
  "odt_set_pull_request",
] as const satisfies readonly WorkspaceScopedOdtToolName[];
export type OdtForwardedTaskToolName = (typeof ODT_FORWARDED_TASK_TOOL_NAMES)[number];

/** The forwarded task tools that also send the caller. */
export const ODT_CALLER_TASK_TOOL_NAMES = [
  ...ODT_SUBAGENT_CALLER_TASK_TOOLS,
  "odt_set_task_artifact",
  "odt_delete_task_artifact",
  "odt_apply_workflow_event",
] as const satisfies readonly OdtForwardedTaskToolName[];

const CALLER_TASK_TOOL_NAME_SET: ReadonlySet<string> = new Set(ODT_CALLER_TASK_TOOL_NAMES);

/**
 * Reports whether a forwarded tool takes a caller: a Workflow designer tool, a caller task tool, or
 * a session tool, a subagent tool, or a Routine tool. A session send uses the caller as its sender.
 */
export const odtToolTakesCaller = (toolName: string): boolean =>
  isOdtWorkflowDesignerToolName(toolName) ||
  isOdtSessionToolName(toolName) ||
  isOdtSubagentToolName(toolName) ||
  isOdtRoutineToolName(toolName) ||
  CALLER_TASK_TOOL_NAME_SET.has(toolName);

/** The bridge commands that need server data and no caller. */
export const ODT_FORWARDED_BRIDGE_COMMANDS = ["odt_mcp_ready", "odt_list_workspaces"] as const;

const forwardedToolNameSchema = z.union([
  z.enum([
    ...ODT_FORWARDED_BRIDGE_COMMANDS,
    ...ODT_FORWARDED_TASK_TOOL_NAMES,
    ...ODT_SESSION_TOOL_NAMES,
    ...ODT_SUBAGENT_TOOL_NAMES,
    "odt_list_routines",
  ]),
  z.enum(ODT_WORKFLOW_DESIGNER_TOOL_NAMES),
]);
export type OdtForwardedToolName = z.infer<typeof forwardedToolNameSchema>;

/** One MCP tool call that the runner forwards to the server. */
export const mcpToolInvokeInputSchema = z.strictObject({
  toolName: forwardedToolNameSchema,
  /** The workspace for which the runner resolved the caller chain. */
  workspaceId: z.string().nullable(),
  /** The bridge body without `caller`. The strict tool schema of the server checks it. */
  body: z.json(),
  caller: odtRequestCallerSchema,
});
export type McpToolInvokeInput = z.infer<typeof mcpToolInvokeInputSchema>;

const toolErrorResultSchema = z.strictObject({
  status: z.literal("error"),
  payload: odtToolErrorPayloadSchema,
});
/** The HTTP payload of the bridge: 200 for `ok` and 400 for `error`. */
export const mcpToolInvokeResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), payload: z.json() }),
  toolErrorResultSchema,
]);

/**
 * One call of a Routine change tool, before the runner asks the user. The server checks the call,
 * adds the defaults, and changes nothing.
 */
export const routineToolPrepareInputSchema = mcpToolInvokeInputSchema.extend({
  toolName: z.enum(ODT_ROUTINE_CHANGE_TOOL_NAMES),
  /** The time zone of the runner, for a schedule without one. */
  timeZone: z.string().min(1),
});
export type RoutineToolPrepareInput = z.infer<typeof routineToolPrepareInputSchema>;

export const routineToolPrepareResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ok"),
    /** The exact change. Only the server reads it, when the runner commits it. */
    proposal: z.json(),
    review: routineApprovalReviewSchema,
  }),
  toolErrorResultSchema,
]);

/** Saves a prepared change that the user approved once. A repeated commit changes nothing more. */
export const routineToolCommitInputSchema = z.strictObject({
  workspaceId: z.string().min(1),
  caller: odtRequestCallerSchema,
  proposal: z.json(),
});
export type RoutineToolCommitInput = z.infer<typeof routineToolCommitInputSchema>;

/**
 * Reads the saved owner of a caller chain, or checks that the task or active Workspace Session of
 * a browser tab owner exists. A tab owner reads null.
 */
export const ownerReadInputSchema = z.discriminatedUnion("subject", [
  z.strictObject({
    subject: z.literal("caller"),
    workspaceId: z.string().min(1),
    caller: odtCallerChainSchema,
  }),
  z.strictObject({
    subject: z.literal("tab_owner"),
    owner: browserTabOwnerSchema,
    operation: z.string().min(1),
    draft: draftOwnerFlagSchema,
  }),
]);
export type OwnerReadInput = z.infer<typeof ownerReadInputSchema>;

export const ownerReadResultSchema = z.strictObject({
  owner: runtimeSessionOwnerSchema.nullable(),
});

/** The server requests of the MCP host bridge. */
export const MCP_SERVER_REQUESTS = {
  // A runner stops waiting for a tool when the MCP client closes its request.
  "mcp.toolInvoke": {
    input: mcpToolInvokeInputSchema,
    result: mcpToolInvokeResultSchema,
    cancellable: true,
  },
  "routine.toolPrepare": {
    input: routineToolPrepareInputSchema,
    result: routineToolPrepareResultSchema,
    cancellable: true,
  },
  "routine.toolCommit": {
    input: routineToolCommitInputSchema,
    result: mcpToolInvokeResultSchema,
  },
  "owner.read": { input: ownerReadInputSchema, result: ownerReadResultSchema },
} satisfies Record<string, RunnerLinkOperationSchema>;
