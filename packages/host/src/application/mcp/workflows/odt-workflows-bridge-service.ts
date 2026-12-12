import {
  ODT_MCP_BRIDGE_VERSION,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOWS_MCP_CONNECTED_COMMAND,
  ODT_WORKFLOWS_MCP_READY_COMMAND,
  ODT_WORKFLOW_DESIGNER_TOOL_SCHEMAS,
  type OdtWorkflowDesignerToolName,
  type OdtWorkflowDesignerToolResults,
  type OdtWorkflowsHostBridgeReady,
  odtWorkflowsHostBridgeReadyInputSchema,
  odtWorkflowsMcpConnectedInputSchema,
} from "@openducktor/contracts";
import { type McpToolInvokeInput, type OdtRequestCaller } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { type HostError, HostValidationError } from "../../../effect/host-errors";
import type { CallerChainResolver } from "../../agent-sessions/caller-chain-resolver";
import type {
  ManagedCallerResolverError,
  SavedOwnerResolver,
} from "../../agent-sessions/saved-owner-resolver";
import { parseResponse } from "../odt-mcp-bridge-model";
import { toForwardedToolCall } from "../odt-mcp-tool-forwarding";
import {
  requireRelayedDesignerApproval,
  type WorkflowDesignerApprovalLedger,
} from "./designer-approval-ledger";
import {
  type OdtWorkflowsInputError,
  parseWorkflowsBridgeBody,
  requireWorkflowDesignerCaller,
} from "./odt-workflows-bridge-input";
import { createEditToolHandlers } from "./odt-workflows-edit-tools";
import { createRoleToolHandlers } from "./odt-workflows-role-tools";
import type {
  OdtWorkflowsToolDeps,
  OdtWorkflowsToolError,
  OdtWorkflowsToolHandlers,
} from "./odt-workflows-tool-types";
import { createWorkflowToolHandlers } from "./odt-workflows-workflow-tools";
import type { WorkflowsMcpReadiness } from "./workflows-mcp-readiness";

export { OdtWorkflowsInputError } from "./odt-workflows-bridge-input";

export type OdtWorkflowsBridgeError =
  | OdtWorkflowsToolError
  | ManagedCallerResolverError
  | OdtWorkflowsInputError
  | HostError;

/** The host side of the `openducktor_workflows` MCP server. */
export type OdtWorkflowsBridgeService = {
  /** The bridge version and the tools. The server calls it before it starts. */
  ready(body: JSONType): Effect.Effect<OdtWorkflowsHostBridgeReady, HostValidationError>;
  /**
   * Marks the server of the caller binding in `body` as ready. The server calls it after the
   * runtime finished the MCP initialization with it.
   */
  connected(body: JSONType): Effect.Effect<{ readonly ok: true }, HostValidationError>;
  /**
   * Runs one tool on the server. `body` is the tool input plus `workspaceId`; `caller` is the
   * caller that the runner sent. The root session of the caller must be a Workflow designer
   * Workspace Session of that workspace.
   */
  invokeForwarded<Name extends OdtWorkflowDesignerToolName>(
    toolName: Name,
    body: JSONType,
    caller: OdtRequestCaller,
  ): Effect.Effect<OdtWorkflowDesignerToolResults[Name], OdtWorkflowsBridgeError>;
  /**
   * Runs one tool for the bridge of this process. `body` also has the native `caller`, which the
   * runner part reads into a caller chain before the server part runs the tool.
   */
  invoke<Name extends OdtWorkflowDesignerToolName>(
    toolName: Name,
    body: JSONType,
  ): Effect.Effect<OdtWorkflowDesignerToolResults[Name], OdtWorkflowsBridgeError>;
};

type OdtWorkflowsServerToolsInput = OdtWorkflowsToolDeps & {
  readonly savedOwners: SavedOwnerResolver;
};

type OdtWorkflowsRunnerToolsInput = {
  readonly callerChains: CallerChainResolver;
  readonly designerApprovals: Pick<WorkflowDesignerApprovalLedger, "consume">;
  readonly workflowsReadiness: Pick<WorkflowsMcpReadiness, "markReady">;
};

const parseStartupBody = <Output>(
  command: string,
  schema: z.ZodType<Output>,
  body: JSONType,
): Effect.Effect<Output, HostValidationError> => {
  const input = schema.safeParse(body);
  return input.success
    ? Effect.succeed(input.data)
    : Effect.fail(
        new HostValidationError({
          message: `Invalid ${command} body: ${input.error.message}. Update the host and the @openducktor/mcp command together.`,
          cause: input.error,
        }),
      );
};

/** The server part: it runs a tool for the caller that the runner sent. */
export const createOdtWorkflowsServerTools = ({
  savedOwners,
  ...deps
}: OdtWorkflowsServerToolsInput): Pick<OdtWorkflowsBridgeService, "invokeForwarded"> => {
  const handlers: OdtWorkflowsToolHandlers = {
    ...createWorkflowToolHandlers(deps),
    ...createEditToolHandlers(deps),
    ...createRoleToolHandlers(deps),
  };
  return {
    invokeForwarded: (toolName, body, caller) =>
      Effect.gen(function* () {
        const call = yield* parseWorkflowsBridgeBody(toolName, body, caller);
        yield* requireWorkflowDesignerCaller(savedOwners, toolName, call.workspaceId, call.caller);
        const handler: OdtWorkflowsToolHandlers[typeof toolName] = handlers[toolName];
        // The result schema check keeps a handler from sending a wrong shape.
        return yield* parseResponse(
          toolName,
          ODT_WORKFLOW_DESIGNER_TOOL_SCHEMAS[toolName].result,
          yield* handler(call.input),
        );
      }),
  };
};

/**
 * The runner part: the startup calls of the server, and the caller chain and the one-time approval
 * of a tool call. The runner consumes the approval before it forwards the call, because the
 * OpenCode runtime records the approvals on the runner. A call that the server then refuses for
 * its caller has used its approval.
 */
export const createOdtWorkflowsRunnerTools = ({
  callerChains,
  designerApprovals,
  workflowsReadiness,
}: OdtWorkflowsRunnerToolsInput) => {
  /** An input that fails its check consumes nothing: the server reports the input error. */
  const consumeApproval = (toolName: OdtWorkflowDesignerToolName, call: McpToolInvokeInput) =>
    Effect.gen(function* () {
      if (call.caller === null || "rejected" in call.caller) return;
      const parsed = yield* Effect.result(
        parseWorkflowsBridgeBody(toolName, call.body, call.caller),
      );
      if (parsed._tag === "Failure") return;
      yield* requireRelayedDesignerApproval(
        designerApprovals,
        toolName,
        call.caller.nativeCaller,
        parsed.success.input,
      );
    });
  return {
    ready: (body: JSONType) =>
      parseStartupBody(
        ODT_WORKFLOWS_MCP_READY_COMMAND,
        odtWorkflowsHostBridgeReadyInputSchema,
        body,
      ).pipe(
        Effect.map((): OdtWorkflowsHostBridgeReady => ({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
        })),
      ),
    connected: (body: JSONType) =>
      parseStartupBody(
        ODT_WORKFLOWS_MCP_CONNECTED_COMMAND,
        odtWorkflowsMcpConnectedInputSchema,
        body,
      ).pipe(
        Effect.map(({ caller }) => {
          workflowsReadiness.markReady(caller.callerBindingId);
          return { ok: true } as const;
        }),
      ),
    /** The call that the runner forwards to the server. */
    prepare: (
      toolName: OdtWorkflowDesignerToolName,
      body: JSONType,
    ): Effect.Effect<McpToolInvokeInput, HostError> =>
      toForwardedToolCall(callerChains, toolName, body).pipe(
        Effect.tap((call) => consumeApproval(toolName, call)),
      ),
  };
};

/**
 * The runner part and the server part in one process, for tests. The runner composition runs the
 * same parts with the runner link between them.
 */
export const createOdtWorkflowsBridgeService = ({
  callerChains,
  designerApprovals,
  workflowsReadiness,
  ...server
}: OdtWorkflowsServerToolsInput & OdtWorkflowsRunnerToolsInput): OdtWorkflowsBridgeService => {
  const runner = createOdtWorkflowsRunnerTools({
    callerChains,
    designerApprovals,
    workflowsReadiness,
  });
  const { invokeForwarded } = createOdtWorkflowsServerTools(server);
  return {
    ready: runner.ready,
    connected: runner.connected,
    invokeForwarded,
    invoke: (toolName, body) =>
      runner
        .prepare(toolName, body)
        .pipe(Effect.flatMap((call) => invokeForwarded(toolName, call.body, call.caller))),
  };
};
