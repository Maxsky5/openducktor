import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type ListWorkspacesResult,
  isOdtBrowserToolName,
  type OdtBrowserToolName,
  isOdtSessionToolName,
  isOdtSubagentToolName,
  type OdtSubagentToolName,
  type OdtSessionToolName,
  isOdtWorkflowDesignerToolName,
  type OdtBrowserToolResult,
  type OdtHostBridgeReady,
  type OdtToolErrorPayload,
  type OdtWorkflowDesignerToolName,
  type OdtWorkflowDesignerToolResults,
  type OdtWorkflowsHostBridgeReady,
  ODT_WORKFLOWS_MCP_CONNECTED_COMMAND,
  ODT_WORKFLOWS_MCP_READY_COMMAND,
  ODT_WORKSPACE_SCOPED_TOOL_NAMES,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType } from "zod";
import type {
  OdtMcpTaskToolName,
  OdtSessionToolResult,
  WorkspaceScopedOdtToolResult,
} from "../../application/mcp/odt-mcp-bridge-service";
import { readMcpBridgeRequestBody } from "./mcp-bridge-request-body";
import {
  bridgeErrorPayload,
  bridgeMessagePayload,
  errorMessage,
  type McpHostBridgeError,
  toMcpHostBridgeError,
} from "../../application/mcp/mcp-host-bridge-errors";

type BridgeHttpResponse = {
  readonly body: string | undefined;
  readonly statusCode: number;
};

/** A tool result of this process, or the payload that the server sent for a forwarded tool. */
type BridgeHttpPayload =
  | { readonly ok: true }
  | ListWorkspacesResult
  | OdtBrowserToolResult
  | OdtHostBridgeReady
  | OdtToolErrorPayload
  | OdtSessionToolResult
  | OdtWorkflowsHostBridgeReady
  | OdtWorkflowDesignerToolResults[keyof OdtWorkflowDesignerToolResults]
  | WorkspaceScopedOdtToolResult
  | JSONType;

type BridgeCall = Effect.Effect<BridgeHttpPayload, McpHostBridgeError>;

/** The ODT tools that the HTTP bridge runs with the bodies of its requests. */
export type McpHostBridgeService = {
  ready(body: JSONType): BridgeCall;
  listWorkspaces(body: JSONType): BridgeCall;
  invoke(toolName: OdtMcpTaskToolName, body: JSONType): BridgeCall;
  invokeBrowserTool(toolName: OdtBrowserToolName, body: JSONType): BridgeCall;
  invokeSessionTool(toolName: OdtSessionToolName | OdtSubagentToolName, body: JSONType): BridgeCall;
};

/** The `openducktor_workflows` commands and tools that the HTTP bridge runs. */
export type McpHostWorkflowsService = {
  ready(body: JSONType): BridgeCall;
  connected(body: JSONType): BridgeCall;
  invoke(toolName: OdtWorkflowDesignerToolName, body: JSONType): BridgeCall;
};

const APP_TOKEN_HEADER = "x-openducktor-app-token";

const isTaskToolName = (command: string): command is OdtMcpTaskToolName =>
  !isOdtBrowserToolName(command) &&
  !isOdtSessionToolName(command) &&
  !isOdtSubagentToolName(command) &&
  ODT_WORKSPACE_SCOPED_TOOL_NAMES.some((toolName) => toolName === command);

const bridgeHttpResponse = (
  statusCode: number,
  payload: BridgeHttpPayload,
): BridgeHttpResponse => ({
  body: JSON.stringify(payload),
  statusCode,
});

const bridgeErrorResponse = (cause: McpHostBridgeError): BridgeHttpResponse =>
  bridgeHttpResponse(400, bridgeErrorPayload(cause, errorMessage(cause)));

const sendJson = (response: ServerResponse, { body, statusCode }: BridgeHttpResponse): void => {
  if (response.headersSent || response.writableEnded || response.destroyed) {
    return;
  }
  response.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(body);
};

/** Serves `/health` and the `/invoke/<command>` routes of the MCP host bridge. */
export const createBridgeRequestHandler =
  (bridgeService: McpHostBridgeService, workflowsService: McpHostWorkflowsService, token: string) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    const handle = Effect.gen(function* () {
      if (request.method === "GET" && request.url === "/health") {
        return bridgeHttpResponse(200, { ok: true });
      }

      if (request.method !== "POST" || !request.url?.startsWith("/invoke/")) {
        return bridgeHttpResponse(404, bridgeMessagePayload("MCP host bridge endpoint not found."));
      }

      const receivedToken = request.headers[APP_TOKEN_HEADER];
      if (receivedToken !== token) {
        return bridgeHttpResponse(
          receivedToken === undefined ? 401 : 403,
          bridgeMessagePayload(
            receivedToken === undefined
              ? "Missing OpenDucktor web host app token."
              : "Invalid OpenDucktor web host app token.",
          ),
        );
      }

      const command = decodeURIComponent(request.url.slice("/invoke/".length));
      const body = yield* readMcpBridgeRequestBody(request, command);
      if (command === "odt_mcp_ready") {
        return bridgeHttpResponse(200, yield* bridgeService.ready(body));
      }
      if (command === "odt_list_workspaces") {
        return bridgeHttpResponse(200, yield* bridgeService.listWorkspaces(body));
      }
      // The `openducktor_workflows` server checks the bridge before it starts. After the MCP
      // initialization, a server with a caller binding reports that it is connected.
      if (command === ODT_WORKFLOWS_MCP_READY_COMMAND) {
        return bridgeHttpResponse(200, yield* workflowsService.ready(body));
      }
      if (command === ODT_WORKFLOWS_MCP_CONNECTED_COMMAND) {
        return bridgeHttpResponse(200, yield* workflowsService.connected(body));
      }
      // Workflow designer tools run only for a Workflow designer session.
      if (isOdtWorkflowDesignerToolName(command)) {
        return bridgeHttpResponse(200, yield* workflowsService.invoke(command, body));
      }

      // Browser tools resolve their task or Workspace Session from the calling session.
      if (isOdtBrowserToolName(command)) {
        return bridgeHttpResponse(200, yield* bridgeService.invokeBrowserTool(command, body));
      }
      if (isOdtSessionToolName(command) || isOdtSubagentToolName(command)) {
        return bridgeHttpResponse(200, yield* bridgeService.invokeSessionTool(command, body));
      }
      if (!isTaskToolName(command)) {
        return bridgeHttpResponse(
          404,
          bridgeMessagePayload(`Unknown MCP host bridge command: ${command}`),
        );
      }

      return bridgeHttpResponse(200, yield* bridgeService.invoke(command, body));
    });
    // A client that stops waiting, for example at its time limit, also stops the host work.
    const abandoned = new AbortController();
    response.once("close", () => {
      if (!response.writableFinished) abandoned.abort();
    });
    Effect.runPromise(Effect.result(handle), { signal: abandoned.signal })
      .then((result) => {
        sendJson(
          response,
          result._tag === "Success" ? result.success : bridgeErrorResponse(result.failure),
        );
      })
      .catch((error) => {
        if (abandoned.signal.aborted) return;
        sendJson(
          response,
          bridgeErrorResponse(toMcpHostBridgeError(error, "mcpHostBridge.serializeResponse")),
        );
      });
  };
