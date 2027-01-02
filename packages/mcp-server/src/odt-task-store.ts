import type { RequestMeta } from "@modelcontextprotocol/sdk/types.js";
import {
  ODT_TOOL_SCHEMAS,
  type OdtRoutineToolName,
  type OdtSubagentToolName,
  isOdtManagedOnlyToolName,
  requiresSubagentCallerCapability,
  ODT_SUBAGENT_CALLER_TASK_TOOLS,
  type OdtBrowserToolName,
  type OdtSessionToolName,
  type OdtToolName,
  type WorkspaceScopedOdtToolName,
} from "@openducktor/contracts";
import type { z } from "zod";
import { requireRuntimeCaller, type RuntimeCallerResolver } from "./runtime-caller";
import {
  OdtHostBridgeClient,
  type OdtHostBridgeClientDeps,
  type OdtHostBridgeClientPort,
} from "./host-bridge-client";
import type { OdtStoreOptions } from "./store-context";
import { OdtToolError } from "./tool-results";

export type OdtTaskStoreDeps = OdtHostBridgeClientDeps & {
  client?: OdtHostBridgeClientPort;
};

type ToolInput<Name extends OdtToolName> = z.infer<(typeof ODT_TOOL_SCHEMAS)[Name]>;
/**
 * Tools that name the calling session of a managed runtime. The host keeps a task session on its
 * own task, names the sender of a message, and finds the owner of a browser tab from it. A call
 * from a user client names no caller.
 */
export type CallerToolName =
  | (typeof ODT_SUBAGENT_CALLER_TASK_TOOLS)[number]
  | "odt_delete_task_artifact"
  | "odt_apply_workflow_event"
  | "odt_publish_html"
  | OdtBrowserToolName
  | OdtSessionToolName
  | OdtRoutineToolName
  | OdtSubagentToolName;
export type PlainWorkspaceToolName = Exclude<
  WorkspaceScopedOdtToolName,
  "odt_set_task_artifact" | CallerToolName
>;

export class OdtTaskStore {
  readonly workspaceId: string | undefined;
  private readonly resolveCaller: RuntimeCallerResolver | undefined;
  private readonly supportsSubagents: boolean;
  private readonly client: OdtHostBridgeClientPort;

  constructor(options: Omit<OdtStoreOptions, "activeStatuses">, deps: OdtTaskStoreDeps = {}) {
    this.workspaceId = options.workspaceId;
    this.resolveCaller = options.resolveCaller;
    this.supportsSubagents = options.toolSupport?.subagents === true;
    this.client =
      deps.client ??
      new OdtHostBridgeClient(
        { baseUrl: options.hostUrl, appToken: options.hostToken },
        { fetchImpl: deps.fetchImpl },
      );
  }

  private resolveWorkspaceId(
    toolName: WorkspaceScopedOdtToolName,
    input: Pick<ToolInput<WorkspaceScopedOdtToolName>, "workspaceId">,
  ): string {
    const workspaceId = input.workspaceId ?? this.workspaceId;
    if (workspaceId) {
      return workspaceId;
    }

    throw new OdtToolError({
      code: "ODT_WORKSPACE_MISSING",
      message: `Missing workspaceId for workspace-scoped tool '${toolName}'. Start @openducktor/mcp with --workspace-id or provide workspaceId in the tool input.`,
      details: { toolName },
    });
  }

  async callWorkspaceTask<Name extends PlainWorkspaceToolName>(
    toolName: Name,
    input: ToolInput<Name>,
  ) {
    const workspaceId = this.resolveWorkspaceId(toolName, input);
    return this.client.call(toolName, workspaceId, input);
  }

  /**
   * `meta` is the `_meta` of the MCP request. OpenCode and Codex name the calling session there. A
   * tool that only a managed session gets needs its caller.
   */
  async callWithCaller<Name extends CallerToolName>(
    toolName: Name,
    input: ToolInput<Name>,
    meta: RequestMeta | undefined,
  ) {
    const caller = isOdtManagedOnlyToolName(toolName)
      ? requireRuntimeCaller(this.resolveCaller, meta)
      : this.resolveCaller?.(meta);
    const workspaceId =
      caller && this.workspaceId && toolName === "odt_list_sessions"
        ? this.workspaceId
        : this.resolveWorkspaceId(toolName, input);
    const includeCaller = this.supportsSubagents || !requiresSubagentCallerCapability(toolName);
    return this.client.call(toolName, workspaceId, input, includeCaller ? caller : undefined);
  }

  async listWorkspaces() {
    return this.client.listWorkspaces();
  }

  async setTaskArtifact(input: ToolInput<"odt_set_task_artifact">, meta?: RequestMeta) {
    const caller = this.resolveCaller?.(meta);
    const { content, ...bridgeInput } = input;
    if (content !== undefined) {
      // The encoder replaces half of a surrogate pair without an error, which changes the document.
      const bytes = Buffer.from(content, "utf8");
      if (bytes.toString("utf8") !== content) {
        throw invalidArtifactContent(
          "Artifact text contains an unpaired Unicode surrogate. Supply valid UTF-8 text or exact base64 bytes.",
        );
      }
      bridgeInput.dataBase64 = bytes.toString("base64");
    } else if (
      input.dataBase64 !== undefined &&
      Buffer.from(input.dataBase64, "base64").toString("base64") !== input.dataBase64
    ) {
      throw invalidArtifactContent(
        "Artifact content is not canonical base64. Encode the original bytes as padded base64.",
      );
    }
    const workspaceId = this.resolveWorkspaceId("odt_set_task_artifact", input);
    return this.client.call("odt_set_task_artifact", workspaceId, bridgeInput, caller);
  }
}

const invalidArtifactContent = (message: string) =>
  new OdtToolError({ code: "ODT_TOOL_INPUT_INVALID", message });
