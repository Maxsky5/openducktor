import {
  type ListWorkspacesResult,
  ODT_BROWSER_BRIDGE_TIMEOUT_MS,
  ODT_HOST_BRIDGE_RESPONSE_SCHEMAS,
  ODT_MCP_BRIDGE_VERSION,
  ODT_TOOL_SCHEMAS,
  ODT_SUBAGENT_TOOL_NAMES,
  isOdtSubagentToolName,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOWS_MCP_CONNECTED_COMMAND,
  ODT_WORKFLOWS_MCP_READY_COMMAND,
  type OdtWorkflowDesignerToolInputs,
  type OdtWorkflowDesignerToolName,
  type OdtWorkflowsHostBridgeReady,
  type OdtWorkflowsHostBridgeReadyInput,
  type OdtWorkflowsMcpConnectedInput,
  odtWorkflowsHostBridgeReadySchema,
  type OdtCaller,
  type OdtBrowserToolName,
  type OdtBrowserToolResult,
  type OdtHostBridgeReady,
  type OdtSessionToolName,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  type OdtToolName,
  odtHostBridgeReadySchema,
  odtToolErrorPayloadSchema,
  type WorkspaceScopedOdtToolName,
} from "@openducktor/contracts";
import { z } from "zod";
import { normalizeBaseUrl } from "./path-utils";
import { type McpToolPayload, OdtToolError } from "./tool-results";

type ToolInput<Name extends OdtToolName> = z.infer<(typeof ODT_TOOL_SCHEMAS)[Name]>;
type ToolOutput<Name extends OdtToolName> = z.infer<
  (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[Name]
>;
/** Workspace task tools. Managed artifact writes and workflow events also send their native caller. */
export type WorkspaceTaskToolName = Exclude<
  WorkspaceScopedOdtToolName,
  OdtBrowserToolName | OdtSessionToolName
>;
type OdtToolInput = ToolInput<OdtToolName> & { caller?: OdtCaller; callerWorkspaceId?: string };
type BrowserBridgeBody = ToolInput<OdtBrowserToolName> & {
  workspaceId: string;
  caller: OdtCaller;
};
/**
 * A workflows tool input after MCP validation, with the workspace and the native caller. The host
 * checks the whole body.
 */
export type OdtWorkflowsBridgeBody = OdtWorkflowDesignerToolInputs[OdtWorkflowDesignerToolName] & {
  readonly workspaceId: string;
  readonly caller: OdtCaller;
};
type BridgeRequestHeaders = {
  Accept: "application/json";
  "Content-Type": "application/json";
  "x-openducktor-app-token"?: string;
};

export type OdtHostBridgeClientPort = {
  ready(): Promise<OdtHostBridgeReady>;
  listWorkspaces(): Promise<ListWorkspacesResult>;
  call<Name extends WorkspaceTaskToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller?: OdtCaller,
  ): Promise<ToolOutput<Name>>;
  /** A managed session names itself as `caller`. Another client sends none. */
  callSessionTool<Name extends OdtSessionToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller?: OdtCaller,
  ): Promise<ToolOutput<Name>>;
  /** The host resolves the task or Workspace Session of the call from `caller`. */
  callBrowserTool<Name extends OdtBrowserToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller: OdtCaller,
  ): Promise<OdtBrowserToolResult>;
};

export type OdtHostBridgeClientOptions = {
  baseUrl: string;
  appToken?: string | undefined;
};

/** The part of a `fetch` response that the client reads. */
export type BridgeResponse = Pick<Response, "ok" | "status" | "statusText" | "json">;

export type OdtHostBridgeClientDeps = {
  fetchImpl?: ((input: string, init: RequestInit) => Promise<BridgeResponse>) | undefined;
};

const DEFAULT_TIMEOUT_MS = 10_000;
const READY_TOOL_NAME = "odt_mcp_ready";
const causeTextSchema = z.string();
const causePrimitiveSchema = z.union([
  z.number(),
  z.nan(),
  z.literal(Infinity),
  z.literal(-Infinity),
  z.boolean(),
]);
const issuePathEntrySchema = z.union([z.string(), z.number()]);

const toCauseMessage = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.trim().length > 0) {
    return cause.message;
  }
  const text = causeTextSchema.safeParse(cause);
  if (text.success && text.data.trim().length > 0) {
    return text.data.trim();
  }
  const primitive = causePrimitiveSchema.safeParse(cause);
  if (primitive.success) {
    return String(primitive.data);
  }
  return "Unknown bridge error";
};

const toIssueDetails = (
  error: z.ZodError,
): Array<{
  path: Array<string | number>;
  message: string;
  code: string;
}> => {
  return error.issues.map((issue) => ({
    path: issue.path.flatMap((entry) => {
      const parsed = issuePathEntrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
    message: issue.message,
    code: issue.code,
  }));
};

const parseHostResponse = <Output>(
  schema: z.ZodType<Output>,
  payload: McpToolPayload,
  command: string,
): Output => {
  const parsed = schema.safeParse(payload);
  if (parsed.success) {
    return parsed.data;
  }

  throw new OdtToolError({
    code: "ODT_HOST_RESPONSE_INVALID",
    message: `Invalid response from host ${command}: ${parsed.error.message}`,
    details: { command },
    issues: toIssueDetails(parsed.error),
  });
};

function parseToolResponse<Name extends OdtToolName>(
  command: Name,
  payload: McpToolPayload,
): ToolOutput<Name>;
function parseToolResponse(command: OdtToolName, payload: McpToolPayload) {
  return parseHostResponse<ToolOutput<OdtToolName>>(
    ODT_HOST_BRIDGE_RESPONSE_SCHEMAS[command],
    payload,
    command,
  );
}

const createBridgeHttpError = async (
  response: BridgeResponse,
  action: string,
): Promise<OdtToolError> => {
  try {
    const body = await response.json();
    const parsedPayload = odtToolErrorPayloadSchema.safeParse(body);
    if (parsedPayload.success) {
      const { code, message, details, issues } = parsedPayload.data.error;
      return new OdtToolError({ code, message, details, issues });
    }
  } catch {
    // Non-JSON bridge failures are normalized below with HTTP context.
  }

  return new OdtToolError({
    code: "ODT_HOST_BRIDGE_ERROR",
    message: `${action} failed with HTTP ${response.status} ${response.statusText}`,
    details: {
      action,
      status: response.status,
      statusText: response.statusText,
    },
  });
};

const createBridgeTransportError = (action: string, cause: unknown): OdtToolError => {
  return new OdtToolError(
    {
      code: "ODT_HOST_BRIDGE_ERROR",
      message: `${action} failed: ${toCauseMessage(cause)}`,
      details: { action },
    },
    { cause },
  );
};

const createBridgeJsonError = (action: string, cause: unknown): OdtToolError => {
  return new OdtToolError(
    {
      code: "ODT_HOST_RESPONSE_INVALID",
      message: `Invalid JSON response from ${action}: ${toCauseMessage(cause)}`,
      details: { action },
    },
    { cause },
  );
};

/** Fails when the ready reply lacks a required tool. `label` names the tool set in the error. */
const assertToolCoverage = (
  required: readonly string[],
  ready: { readonly toolNames: readonly string[] },
  label: string,
): void => {
  const missing = required.filter((toolName) => !ready.toolNames.includes(toolName));
  if (missing.length > 0) {
    throw new OdtToolError({
      code: "ODT_HOST_RESPONSE_INVALID",
      message: `OpenDucktor host bridge is missing required ${label} tools: ${missing.join(", ")}`,
      details: { missingToolNames: missing },
    });
  }
};

export class OdtHostBridgeClient implements OdtHostBridgeClientPort {
  private readonly baseUrl: string;
  private readonly appToken: string | undefined;
  private readonly fetchImpl: NonNullable<OdtHostBridgeClientDeps["fetchImpl"]>;

  constructor(options: OdtHostBridgeClientOptions, deps: OdtHostBridgeClientDeps = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.appToken = options.appToken;
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async ready(): Promise<OdtHostBridgeReady> {
    const ready = await this.readReadyResponse(
      READY_TOOL_NAME,
      await this.post(READY_TOOL_NAME, {}, DEFAULT_TIMEOUT_MS),
      odtHostBridgeReadySchema,
      "is incompatible",
    );
    assertToolCoverage(
      Object.keys(ODT_TOOL_SCHEMAS).filter((name) => !isOdtSubagentToolName(name)),
      ready,
      "MCP",
    );
    if (ready.toolNames.some(isOdtSubagentToolName)) {
      assertToolCoverage(ODT_SUBAGENT_TOOL_NAMES, ready, "subagent");
    }
    return ready;
  }

  async listWorkspaces(): Promise<ListWorkspacesResult> {
    return this.invokeJson("odt_list_workspaces", {});
  }

  async call<Name extends WorkspaceTaskToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller?: OdtCaller,
  ): Promise<ToolOutput<Name>> {
    const body: OdtToolInput = {
      ...input,
      workspaceId,
    };
    if (caller) {
      body.caller = caller;
    }
    return this.invokeJson(
      toolName,
      body,
      isOdtSubagentToolName(toolName) ? ODT_BROWSER_BRIDGE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
    );
  }

  async callSessionTool<Name extends OdtSessionToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller?: OdtCaller,
  ): Promise<ToolOutput<Name>> {
    const body: OdtToolInput = { ...input, workspaceId };
    if (caller) {
      body.caller = caller;
      if (
        toolName === "odt_list_sessions" &&
        input.workspaceId &&
        input.workspaceId !== workspaceId
      ) {
        body.callerWorkspaceId = workspaceId;
        body.workspaceId = input.workspaceId;
      }
    }
    // A wait can hold the call for its whole time limit, as a browser wait does, and a send can
    // reattach its target first. A short limit would end a send that the host still delivers.
    return toolName === ODT_WAIT_SESSION_REPLY_TOOL_NAME ||
      toolName === ODT_SEND_SESSION_MESSAGE_TOOL_NAME
      ? this.invokeJson(toolName, body, ODT_BROWSER_BRIDGE_TIMEOUT_MS)
      : this.invokeJson(toolName, body);
  }

  async callBrowserTool<Name extends OdtBrowserToolName>(
    toolName: Name,
    workspaceId: string,
    input: ToolInput<Name>,
    caller: OdtCaller,
  ): Promise<OdtBrowserToolResult> {
    const body: BrowserBridgeBody = { ...input, workspaceId, caller };
    return this.invokeJson(toolName, body, ODT_BROWSER_BRIDGE_TIMEOUT_MS);
  }

  private async invokeJson<Name extends OdtBrowserToolName>(
    command: Name,
    input: BrowserBridgeBody,
    timeoutMs: number,
  ): Promise<OdtBrowserToolResult>;
  private async invokeJson<Name extends OdtToolName>(
    command: Name,
    input: OdtToolInput,
    timeoutMs?: number,
  ): Promise<ToolOutput<Name>>;
  private async invokeJson(
    command: OdtToolName,
    input: OdtToolInput | BrowserBridgeBody,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<ToolOutput<OdtToolName>> {
    const response = await this.post(command, input, timeoutMs);
    const payload = await this.readResponseJson(response, `host ${command}`);
    return parseToolResponse(command, payload);
  }

  /** Checks that the host serves every tool of the `openducktor_workflows` server. */
  async workflowsReady(): Promise<OdtWorkflowsHostBridgeReady> {
    const command = ODT_WORKFLOWS_MCP_READY_COMMAND;
    const body: OdtWorkflowsHostBridgeReadyInput = {};
    const ready = await this.readReadyResponse(
      command,
      await this.post(command, body, DEFAULT_TIMEOUT_MS),
      odtWorkflowsHostBridgeReadySchema,
      "has no compatible workflows tools",
    );
    assertToolCoverage(ODT_WORKFLOW_DESIGNER_TOOL_NAMES, ready, "workflows");
    return ready;
  }

  /**
   * Tells the host that the runtime finished the MCP initialization with the
   * `openducktor_workflows` server of the caller binding.
   */
  async workflowsConnected(caller: OdtWorkflowsMcpConnectedInput["caller"]): Promise<void> {
    const body: OdtWorkflowsMcpConnectedInput = { caller };
    await this.post(ODT_WORKFLOWS_MCP_CONNECTED_COMMAND, body, DEFAULT_TIMEOUT_MS);
  }

  /** Calls one tool of the `openducktor_workflows` server. The host checks the result. */
  async callWorkflowsTool(
    toolName: OdtWorkflowDesignerToolName,
    body: OdtWorkflowsBridgeBody,
  ): Promise<McpToolPayload> {
    return this.readResponseJson(
      await this.post(toolName, body, DEFAULT_TIMEOUT_MS),
      `host ${toolName}`,
    );
  }

  private async post(
    command: string,
    input:
      | Record<string, never>
      | OdtToolInput
      | BrowserBridgeBody
      | OdtWorkflowsBridgeBody
      | OdtWorkflowsHostBridgeReadyInput
      | OdtWorkflowsMcpConnectedInput,
    timeoutMs: number,
  ): Promise<BridgeResponse> {
    const url = new URL(`/invoke/${command}`, this.baseUrl);
    const action = `host ${command}`;
    const headers: BridgeRequestHeaders = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (this.appToken) {
      headers["x-openducktor-app-token"] = this.appToken;
    }
    const response = await this.fetchBridge(
      url.toString(),
      {
        method: "POST",
        headers,
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(timeoutMs),
      },
      action,
    );

    if (!response.ok) {
      throw await createBridgeHttpError(response, action);
    }
    return response;
  }

  private async fetchBridge(
    input: string,
    init: RequestInit,
    action: string,
  ): Promise<BridgeResponse> {
    try {
      return await this.fetchImpl(input, init);
    } catch (error) {
      throw createBridgeTransportError(action, error);
    }
  }

  /** The JSON body of a host reply. The caller checks its shape. */
  private async readResponseJson(
    response: BridgeResponse,
    action: string,
  ): Promise<McpToolPayload> {
    try {
      // SAFETY: `response.json()` parses JSON text, so it gives only JSON values.
      return (await response.json()) as McpToolPayload;
    } catch (error) {
      throw createBridgeJsonError(action, error);
    }
  }

  /** Checks a ready reply. `incompatible` says what the host lacks when the reply is invalid. */
  private async readReadyResponse<Ready>(
    command: string,
    response: BridgeResponse,
    schema: z.ZodType<Ready>,
    incompatible: string,
  ): Promise<Ready> {
    const ready = schema.safeParse(await this.readResponseJson(response, `host ${command}`));
    if (!ready.success) {
      throw new OdtToolError({
        code: "ODT_HOST_RESPONSE_INVALID",
        message: `The OpenDucktor host bridge ${incompatible}. Update the host and MCP client together to bridge version ${ODT_MCP_BRIDGE_VERSION}.`,
        details: { command },
        issues: toIssueDetails(ready.error),
      });
    }
    return ready.data;
  }
}
