import {
  isNoProjectWorkspace,
  type ListWorkspacesResult,
  ODT_HOST_BRIDGE_RESPONSE_SCHEMAS,
  ODT_MCP_BRIDGE_VERSION,
  ODT_MCP_TOOL_NAMES,
  availableOdtTools,
  ODT_TOOL_SCHEMAS,
  TASK_CLOSED_STATE,
  type OdtHostBridgeReady,
  type OdtSessionToolName,
  isOdtSubagentToolName,
  type OdtSubagentToolName,
  type WorkflowDescriptor,
} from "@openducktor/contracts";
import {
  type OdtForwardedTaskToolName,
  type OdtRequestCaller,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { parseResponse, parseToolInput } from "./odt-mcp-bridge-model";
import { executeOdtMcpMutationTool } from "./odt-mcp-bridge-mutation-tools";
import { executeOdtMcpReadTool } from "./odt-mcp-bridge-read-tools";
import {
  executeOdtMcpSessionTool,
  type OdtMcpSessionToolsError,
  type OdtSessionToolResult,
} from "./odt-mcp-bridge-session-tools";
import {
  createOdtMcpToolContext,
  type CreateOdtMcpToolContextInput,
  ODT_MCP_READ_TOOL_NAMES,
  type OdtMcpBridgeError,
  type OdtMcpReadToolName,
  type OdtMcpTaskToolName,
} from "./odt-mcp-bridge-tool-context";
import { executeSubagentTool } from "./odt-mcp-bridge-subagent-tools";

export type { OdtMcpBrowserBridgeError } from "./odt-mcp-bridge-browser-tools";
export type { OdtMcpSessionToolsError, OdtSessionToolResult } from "./odt-mcp-bridge-session-tools";
export type { OdtMcpTaskToolName } from "./odt-mcp-bridge-tool-context";

export type WorkspaceScopedOdtToolResult = z.output<
  (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[OdtMcpTaskToolName]
>;

/** The ODT tools that the server runs for the bridge of a runner. */
export type OdtMcpServerTools = {
  ready(input?: JSONType): Effect.Effect<OdtHostBridgeReady, OdtMcpBridgeError>;
  listWorkspaces(input?: JSONType): Effect.Effect<ListWorkspacesResult, OdtMcpBridgeError>;
  /**
   * Runs one task tool on the server. `body` is the tool input plus `workspaceId`; `caller` is the
   * caller that the runner sent. Managed task mutations take a caller.
   */
  invokeForwarded(
    toolName: OdtForwardedTaskToolName,
    body: JSONType,
    caller: OdtRequestCaller,
  ): Effect.Effect<WorkspaceScopedOdtToolResult, OdtMcpBridgeError>;
  /**
   * Runs one session tool on the server. `body` is the tool input plus `workspaceId`; `caller` is
   * the caller that the runner sent. Sends and subagent tools use it.
   */
  invokeForwardedSessionTool(
    toolName: OdtSessionToolName | OdtSubagentToolName,
    body: JSONType,
    caller: OdtRequestCaller,
  ): Effect.Effect<OdtSessionToolResult, OdtMcpSessionToolsError>;
};

export const createOdtMcpServerTools = (input: CreateOdtMcpToolContextInput): OdtMcpServerTools => {
  const context = createOdtMcpToolContext(input);
  return {
    ready() {
      // The catalog also has the versions that tasks still use, so a state that a later version
      // dropped stays a valid status filter.
      return context.workspaceWorkflows.catalog().pipe(
        Effect.map(({ workflows }) => ({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: availableOdtTools(ODT_MCP_TOOL_NAMES, !!context.subagents),
          activeStatuses: hostActiveStatuses(workflows),
        })),
      );
    },
    listWorkspaces(input) {
      return Effect.gen(function* () {
        yield* parseToolInput(
          "odt_list_workspaces",
          ODT_TOOL_SCHEMAS.odt_list_workspaces,
          input ?? {},
        );
        return yield* parseResponse("odt_list_workspaces", RESPONSE_SCHEMAS.odt_list_workspaces, {
          workspaces: (yield* context.workspaceSettingsService.listWorkspaces()).map(
            ({ workspaceId, workspaceName }) => ({
              workspaceId,
              name: isNoProjectWorkspace(workspaceId)
                ? `${workspaceName} (no task board)`
                : workspaceName,
            }),
          ),
        });
      });
    },
    invokeForwarded: (toolName, body, caller) =>
      isOdtMcpReadToolName(toolName)
        ? executeOdtMcpReadTool(context, toolName, body)
        : executeOdtMcpMutationTool(context, toolName, body, caller),
    invokeForwardedSessionTool: (toolName, body, caller) =>
      isOdtSubagentToolName(toolName)
        ? executeSubagentTool(context, toolName, body, caller)
        : executeOdtMcpSessionTool(context, toolName, body, caller),
  };
};

const RESPONSE_SCHEMAS = ODT_HOST_BRIDGE_RESPONSE_SCHEMAS;

/** The states other than `closed` in the catalog workflows, unique, in first-use order. */
const hostActiveStatuses = (workflows: readonly WorkflowDescriptor[]): string[] => [
  ...new Set(
    workflows.flatMap(({ definition }) =>
      definition.states.flatMap(({ id }) => (id === TASK_CLOSED_STATE ? [] : [id])),
    ),
  ),
];

const READ_TOOL_NAMES: ReadonlySet<OdtMcpTaskToolName> = new Set(ODT_MCP_READ_TOOL_NAMES);

const isOdtMcpReadToolName = (toolName: OdtForwardedTaskToolName): toolName is OdtMcpReadToolName =>
  READ_TOOL_NAMES.has(toolName);
