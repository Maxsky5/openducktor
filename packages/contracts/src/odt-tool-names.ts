import {
  isOdtBrowserToolName,
  ODT_BROWSER_READ_TOOL_NAMES,
  ODT_BROWSER_TOOL_NAMES,
} from "./odt-browser-tool-schemas";

/** The name under which runtimes register the managed OpenDucktor MCP server. */
export const ODT_MCP_SERVER_NAME = "openducktor";

/** The name under which runtimes register the MCP server of the Workflow designer role. */
export const ODT_WORKFLOWS_MCP_SERVER_NAME = "openducktor_workflows" as const;

export type OdtMcpServerName = typeof ODT_MCP_SERVER_NAME | typeof ODT_WORKFLOWS_MCP_SERVER_NAME;

/** Whether `name` is one of OpenDucktor's own managed MCP servers. */
export const isManagedOdtMcpServerName = (name: string): name is OdtMcpServerName =>
  name === ODT_MCP_SERVER_NAME || name === ODT_WORKFLOWS_MCP_SERVER_NAME;

export const ODT_WORKSPACE_DISCOVERY_TOOL_NAME = "odt_get_workspaces" as const;

/** Publishes an HTML preview in the calling session and stores it on the host. */
export const ODT_HTML_PREVIEW_TOOL_NAME = "odt_publish_html" as const;

export const ODT_WORKFLOW_AGENT_TOOL_NAMES = [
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

export const ODT_WORKFLOW_AGENT_BLOCKED_TOOL_NAMES = [ODT_WORKSPACE_DISCOVERY_TOOL_NAME] as const;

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
] as const;

export const ODT_MCP_TOOL_NAMES = [
  ...ODT_WORKFLOW_AGENT_BLOCKED_TOOL_NAMES,
  ...ODT_WORKFLOW_AGENT_TOOL_NAMES,
] as const;

export const ODT_TOOL_NAMES = ODT_MCP_TOOL_NAMES;

/** Tools that need the session of a managed runtime. Other MCP clients never get them. */
export const isOdtManagedOnlyToolName = (name: string): boolean =>
  isOdtBrowserToolName(name) || name === ODT_HTML_PREVIEW_TOOL_NAME;

/** Tools that an MCP client without `ODT_ALLOWED_TOOLS` gets. */
export const ODT_EXTERNAL_MCP_TOOL_NAMES = ODT_MCP_TOOL_NAMES.filter(
  (name) => !isOdtManagedOnlyToolName(name),
);
