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
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { HostValidationError } from "../../../effect/host-errors";
import type {
  ManagedCallerResolver,
  ManagedCallerResolverError,
} from "../../agent-sessions/managed-caller-resolver";
import { parseResponse } from "../odt-mcp-bridge-model";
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
  | OdtWorkflowsInputError;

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
   * Runs one tool. `body` is the tool input plus `workspaceId` and the native `caller`. The root
   * session of the caller must be a Workflow designer Workspace Session of that workspace.
   */
  invoke<Name extends OdtWorkflowDesignerToolName>(
    toolName: Name,
    body: JSONType,
  ): Effect.Effect<OdtWorkflowDesignerToolResults[Name], OdtWorkflowsBridgeError>;
};

type CreateOdtWorkflowsBridgeServiceInput = OdtWorkflowsToolDeps & {
  readonly managedCallers: ManagedCallerResolver;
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

export const createOdtWorkflowsBridgeService = ({
  managedCallers,
  designerApprovals,
  workflowsReadiness,
  ...deps
}: CreateOdtWorkflowsBridgeServiceInput): OdtWorkflowsBridgeService => {
  const handlers: OdtWorkflowsToolHandlers = {
    ...createWorkflowToolHandlers(deps),
    ...createEditToolHandlers(deps),
    ...createRoleToolHandlers(deps),
  };
  return {
    ready: (body) =>
      parseStartupBody(
        ODT_WORKFLOWS_MCP_READY_COMMAND,
        odtWorkflowsHostBridgeReadyInputSchema,
        body,
      ).pipe(
        Effect.map(() => ({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
        })),
      ),
    connected: (body) =>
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
    invoke: (toolName, body) =>
      Effect.gen(function* () {
        const call = yield* parseWorkflowsBridgeBody(toolName, body);
        yield* requireWorkflowDesignerCaller(
          managedCallers,
          toolName,
          call.workspaceId,
          call.caller,
        );
        yield* requireRelayedDesignerApproval(designerApprovals, toolName, call.caller, call.input);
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
