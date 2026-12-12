import {
  type ListWorkspacesResult,
  ODT_HOST_BRIDGE_RESPONSE_SCHEMAS,
  ODT_MCP_BRIDGE_VERSION,
  ODT_MCP_TOOL_NAMES,
  ODT_TOOL_SCHEMAS,
  TASK_CLOSED_STATE,
  type OdtBrowserToolName,
  type OdtBrowserToolResult,
  type OdtHostBridgeReady,
  type OdtSessionToolName,
  type WorkflowDescriptor,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import {
  executeOdtMcpBrowserTool,
  type OdtMcpBrowserBridgeError,
} from "./odt-mcp-bridge-browser-tools";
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

export type { OdtMcpBrowserBridgeError } from "./odt-mcp-bridge-browser-tools";
export type { OdtMcpSessionToolsError, OdtSessionToolResult } from "./odt-mcp-bridge-session-tools";
export type { OdtMcpTaskToolName } from "./odt-mcp-bridge-tool-context";

export type WorkspaceScopedOdtToolResult = z.output<
  (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[OdtMcpTaskToolName]
>;

export type OdtMcpBridgeService = {
  ready(input?: JSONType): Effect.Effect<OdtHostBridgeReady, OdtMcpBridgeError>;
  listWorkspaces(input?: JSONType): Effect.Effect<ListWorkspacesResult, OdtMcpBridgeError>;
  invoke(
    toolName: OdtMcpTaskToolName,
    input: JSONType,
  ): Effect.Effect<WorkspaceScopedOdtToolResult, OdtMcpBridgeError>;
  /** `input` is the tool input plus `workspaceId` and the calling runtime session. */
  invokeBrowserTool(
    toolName: OdtBrowserToolName,
    input: JSONType,
  ): Effect.Effect<OdtBrowserToolResult, OdtMcpBrowserBridgeError>;
  /** `input` is the tool input plus `workspaceId` and, for a managed session, its caller. */
  invokeSessionTool(
    toolName: OdtSessionToolName,
    input: JSONType,
  ): Effect.Effect<OdtSessionToolResult, OdtMcpSessionToolsError>;
};
export const createOdtMcpBridgeService = (
  input: CreateOdtMcpToolContextInput,
): OdtMcpBridgeService => {
  const context = createOdtMcpToolContext(input);
  return {
    ready() {
      // The catalog also has the versions that tasks still use, so a state that a later version
      // dropped stays a valid status filter.
      return context.workspaceWorkflows.catalog().pipe(
        Effect.map(({ workflows }) => ({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: [...ODT_MCP_TOOL_NAMES],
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
            ({ workspaceId, workspaceName, repoPath }) => ({
              workspaceId,
              name: workspaceName,
              repoPath,
            }),
          ),
        });
      });
    },
    invoke(toolName, input) {
      return Effect.gen(function* () {
        if (isOdtMcpReadToolName(toolName)) {
          return yield* executeOdtMcpReadTool(context, toolName, input);
        }
        return yield* executeOdtMcpMutationTool(context, toolName, input);
      });
    },
    invokeBrowserTool(toolName, input) {
      return executeOdtMcpBrowserTool(context, toolName, input);
    },
    invokeSessionTool(toolName, input) {
      return executeOdtMcpSessionTool(context, toolName, input);
    },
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

const isOdtMcpReadToolName = (toolName: OdtMcpTaskToolName): toolName is OdtMcpReadToolName =>
  READ_TOOL_NAMES.has(toolName);
