import {
  isOdtBrowserToolName,
  ODT_BROWSER_READ_TOOL_NAMES,
  ODT_BROWSER_TOOL_NAMES,
} from "./odt-browser-tool-schemas";
import {
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_SESSION_READ_TOOL_NAMES,
  ODT_SESSION_TOOL_NAMES,
} from "./odt-session-tool-schemas";

/** The name under which runtimes register the managed OpenDucktor MCP server. */
export const ODT_MCP_SERVER_NAME = "openducktor";

/** The name under which runtimes register the MCP server of the Workflow designer role. */
export const ODT_WORKFLOWS_MCP_SERVER_NAME = "openducktor_workflows" as const;

export type OdtMcpServerName = typeof ODT_MCP_SERVER_NAME | typeof ODT_WORKFLOWS_MCP_SERVER_NAME;

/** Whether `name` is one of OpenDucktor's own managed MCP servers. */
export const isManagedOdtMcpServerName = (name: string): name is OdtMcpServerName =>
  name === ODT_MCP_SERVER_NAME || name === ODT_WORKFLOWS_MCP_SERVER_NAME;

/** Lists the workspaces of the host. Every session gets it, to reach the sessions of another one. */
export const ODT_WORKSPACE_DISCOVERY_TOOL_NAME = "odt_list_workspaces" as const;

/** Publishes an HTML preview in the calling session and stores it on the host. */
export const ODT_HTML_PREVIEW_TOOL_NAME = "odt_publish_html" as const;

/**
 * The tools that a role definition can list. Every session gets the session tools, so no role
 * stores them.
 */
export const ODT_ROLE_TOOL_NAMES = [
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
  ODT_HTML_PREVIEW_TOOL_NAME,
  ...ODT_BROWSER_TOOL_NAMES,
] as const;

/** These task calls added caller identity with managed delegation. */
export const ODT_SUBAGENT_CALLER_TASK_TOOLS = [
  "odt_create_task",
  "odt_update_task",
  "odt_set_pull_request",
] as const;
const subagentCallerTasks: ReadonlySet<string> = new Set(ODT_SUBAGENT_CALLER_TASK_TOOLS);
export const requiresSubagentCallerCapability = (name: string): boolean =>
  subagentCallerTasks.has(name);

export const ODT_SUBAGENT_TOOL_NAMES = [
  "odt_list_subagent_models",
  "odt_start_subagent",
  "odt_get_subagent",
  "odt_answer_subagent_question",
  "odt_stop_subagent",
] as const;
export type OdtSubagentToolName = (typeof ODT_SUBAGENT_TOOL_NAMES)[number];
const subagentTools: ReadonlySet<string> = new Set(ODT_SUBAGENT_TOOL_NAMES);
export const isOdtSubagentToolName = (name: string): name is OdtSubagentToolName =>
  subagentTools.has(name);

/** The Routine tools that change a Routine. The user approves each call in OpenDucktor. */
export const ODT_ROUTINE_CHANGE_TOOL_NAMES = [
  "odt_create_routine",
  "odt_update_routine",
  "odt_delete_routine",
] as const;
export type OdtRoutineChangeToolName = (typeof ODT_ROUTINE_CHANGE_TOOL_NAMES)[number];
const routineChangeTools: ReadonlySet<string> = new Set(ODT_ROUTINE_CHANGE_TOOL_NAMES);
export const isOdtRoutineChangeToolName = (name: string): name is OdtRoutineChangeToolName =>
  routineChangeTools.has(name);

export const ODT_ROUTINE_TOOL_NAMES = [
  "odt_list_routines",
  ...ODT_ROUTINE_CHANGE_TOOL_NAMES,
] as const;
export type OdtRoutineToolName = (typeof ODT_ROUTINE_TOOL_NAMES)[number];
const routineTools: ReadonlySet<string> = new Set(ODT_ROUTINE_TOOL_NAMES);
export const isOdtRoutineToolName = (name: string): name is OdtRoutineToolName =>
  routineTools.has(name);

/** The tools that every session gets, whatever its role: the workspaces and their sessions. */
export const ODT_EVERY_SESSION_TOOL_NAMES = [
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  ...ODT_SESSION_TOOL_NAMES,
  ...ODT_SUBAGENT_TOOL_NAMES,
  ...ODT_ROUTINE_TOOL_NAMES,
] as const;

export const ODT_WORKFLOW_AGENT_TOOL_NAMES = [
  ...ODT_ROLE_TOOL_NAMES,
  ...ODT_EVERY_SESSION_TOOL_NAMES,
] as const;

/**
 * Workspace-scoped tools that a session bound to its startup workspace can still point at another
 * workspace with `workspaceId`. The other session tools reach another workspace through its links.
 */
export const ODT_CROSS_WORKSPACE_TOOL_NAMES = [ODT_LIST_SESSIONS_TOOL_NAME] as const;

/** Task tools that read tasks and artifacts and change nothing. */
export const ODT_TASK_READ_TOOL_NAMES = [
  "odt_search_tasks",
  "odt_read_task",
  "odt_read_task_assets",
  "odt_read_task_artifacts",
] as const satisfies readonly (typeof ODT_WORKFLOW_AGENT_TOOL_NAMES)[number][];

/** Tools that change nothing. Clients such as Codex can run them without an approval. */
export const ODT_READ_ONLY_TOOL_NAMES = [
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  ...ODT_TASK_READ_TOOL_NAMES,
  ...ODT_BROWSER_READ_TOOL_NAMES,
  ...ODT_SESSION_READ_TOOL_NAMES,
  "odt_list_subagent_models",
  "odt_get_subagent",
  "odt_list_routines",
] as const;

export const ODT_MCP_TOOL_NAMES = ODT_WORKFLOW_AGENT_TOOL_NAMES;
export const ODT_TOOL_NAMES = ODT_MCP_TOOL_NAMES;

/** The optional tool groups that a runner supports. An older runner lacks a group. */
export type OdtToolSupport = { readonly subagents: boolean; readonly routines: boolean };

/** Prompts, role policies and MCP registration must agree on the runner's tools. */
export const availableOdtTools = <T extends (typeof ODT_MCP_TOOL_NAMES)[number]>(
  tools: readonly T[],
  support: OdtToolSupport,
): T[] =>
  tools.filter(
    (name) =>
      (support.subagents || !isOdtSubagentToolName(name)) &&
      (support.routines || !isOdtRoutineToolName(name)),
  );

/** Tools that need the session of a managed runtime. Other MCP clients never get them. */
export const isOdtManagedOnlyToolName = (name: string): boolean =>
  isOdtBrowserToolName(name) ||
  isOdtSubagentToolName(name) ||
  isOdtRoutineToolName(name) ||
  name === ODT_HTML_PREVIEW_TOOL_NAME;

/** Tools that an MCP client without `ODT_ALLOWED_TOOLS` gets. */
export const ODT_EXTERNAL_MCP_TOOL_NAMES = ODT_MCP_TOOL_NAMES.filter(
  (name) => !isOdtManagedOnlyToolName(name),
);
