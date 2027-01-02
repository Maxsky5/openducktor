import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import {
  type ListWorkspacesResult,
  isOdtBrowserToolName,
  type OdtBrowserToolName,
  isOdtSessionToolName,
  isOdtRoutineToolName,
  type OdtRoutineToolName,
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
import { toHostOperationError } from "../../effect/host-errors";
import { readMcpBridgeRequestBody } from "./mcp-bridge-request-body";
import {
  bridgeErrorPayload,
  bridgeMessagePayload,
  errorMessage,
  type McpHostBridgeError,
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
  /** A change tool waits for the user, so its call has no short time limit. */
  invokeRoutineTool(toolName: OdtRoutineToolName, body: JSONType): BridgeCall;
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
  !isOdtRoutineToolName(command) &&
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

const BRIDGE_ENDPOINT_NOT_FOUND = "MCP host bridge endpoint not found.";

/** Why the bridge refuses a request without its token. */
export const tokenRefusal = (headers: IncomingHttpHeaders, token: string) => {
  const receivedToken = headers[APP_TOKEN_HEADER];
  if (receivedToken === token) return undefined;
  return receivedToken === undefined
    ? { statusCode: 401, reason: "Missing OpenDucktor web host app token." }
    : { statusCode: 403, reason: "Invalid OpenDucktor web host app token." };
};

/** The parts of a bridge request that the handler reads. */
export type BridgeRequest = Readable & Pick<IncomingMessage, "headers" | "method" | "url">;

/** Answers one bridge request. An abort of `signal` also stops the host work. */
export type BridgeResponder = (
  request: BridgeRequest,
  signal: AbortSignal,
) => Promise<BridgeHttpResponse>;

const handleBridgeRequest = (
  bridgeService: McpHostBridgeService,
  workflowsService: McpHostWorkflowsService,
  token: string,
  request: BridgeRequest,
) =>
  Effect.gen(function* () {
    if (request.method === "GET" && request.url === "/health") {
      return bridgeHttpResponse(200, { ok: true });
    }

    if (request.method !== "POST" || !request.url?.startsWith("/invoke/")) {
      return bridgeHttpResponse(404, bridgeMessagePayload(BRIDGE_ENDPOINT_NOT_FOUND));
    }

    const refusal = tokenRefusal(request.headers, token);
    if (refusal)
      return bridgeHttpResponse(refusal.statusCode, bridgeMessagePayload(refusal.reason));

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
    if (isOdtRoutineToolName(command)) {
      return bridgeHttpResponse(200, yield* bridgeService.invokeRoutineTool(command, body));
    }
    if (!isTaskToolName(command)) {
      return bridgeHttpResponse(
        404,
        bridgeMessagePayload(`Unknown MCP host bridge command: ${command}`),
      );
    }

    return bridgeHttpResponse(200, yield* bridgeService.invoke(command, body));
  });

/** Serves `/health` and the `/invoke/<command>` routes of the MCP host bridge. */
export const createBridgeResponder =
  (
    bridgeService: McpHostBridgeService,
    workflowsService: McpHostWorkflowsService,
    token: string,
  ): BridgeResponder =>
  async (request, signal) => {
    const handle = handleBridgeRequest(bridgeService, workflowsService, token, request);
    try {
      const result = await Effect.runPromise(Effect.result(handle), { signal });
      return result._tag === "Success" ? result.success : bridgeErrorResponse(result.failure);
    } catch (error) {
      signal.throwIfAborted();
      return bridgeErrorResponse(toHostOperationError(error, "mcpHostBridge.serializeResponse"));
    }
  };

/** Serves the bridge requests of the HTTP server. */
export const createBridgeRequestHandler =
  (respond: BridgeResponder) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    // A client that stops waiting, for example at its time limit, also stops the host work.
    const abandoned = new AbortController();
    response.once("close", () => {
      if (!response.writableFinished) abandoned.abort();
    });
    respond(request, abandoned.signal).then(
      (result) => sendJson(response, result),
      () => undefined,
    );
  };
