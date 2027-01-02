import {
  isOdtSessionToolName,
  isOdtSubagentToolName,
  isOdtWorkflowDesignerToolName,
} from "@openducktor/contracts";
import {
  type McpToolInvokeInput,
  odtToolTakesCaller,
  type RuntimeSessionOwner,
  type SERVER_REQUESTS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { z, type JSONType } from "zod";
import type { SavedOwnerResolver } from "../../../application/agent-sessions/saved-owner-resolver";
import type { BrowserOwnerAccess } from "../../../application/browser/browser-owner-access";
import type { OdtMcpServerTools } from "../../../application/mcp/odt-mcp-bridge-service";
import type { RoutineTools } from "../../../application/routines/routine-tools";
import type { OdtWorkflowsServerTools } from "../../../application/mcp/workflows/odt-workflows-bridge-service";
import { HostValidationError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import {
  bridgeErrorPayload,
  errorMessage,
  type McpHostBridgeError,
} from "../../../application/mcp/mcp-host-bridge-errors";

const forwardedWorkspace = z.object({ workspaceId: z.string() });

/** The server requests of the MCP host bridge of a runner. */
export type McpServerRequestHandlers = Pick<
  OperationHandlers<typeof SERVER_REQUESTS>,
  "mcp.toolInvoke" | "owner.read" | "routine.toolPrepare" | "routine.toolCommit"
>;

export type CreateMcpServerRequestHandlersInput = {
  bridgeService: OdtMcpServerTools;
  workflowsService: OdtWorkflowsServerTools;
  routineTools: RoutineTools;
  savedOwners: SavedOwnerResolver;
  browserOwners: Pick<BrowserOwnerAccess, "requireOwner">;
};

/** The owner fields of the contract, without the workspace of a saved owner. */
const ownerFields = (owner: RuntimeSessionOwner): RuntimeSessionOwner => {
  const { runtimeKind, runtimeProfileId, externalSessionId } = owner;
  const base = {
    runtimeKind,
    runtimeProfileId,
    externalSessionId,
    ...(owner.delegated && { delegated: owner.delegated }),
  };
  return owner.kind === "task"
    ? { kind: "task", ...base, taskId: owner.taskId, role: owner.role }
    : {
        kind: "workspace",
        ...base,
        sessionId: owner.sessionId,
        archived: owner.archived,
        roleSnapshotId: owner.roleSnapshotId,
      };
};

/** A tool failure is an answer of the server, so the runner gives it to the agent unchanged. */
const toToolError = (cause: McpHostBridgeError) =>
  Effect.succeed({
    status: "error" as const,
    payload: bridgeErrorPayload(cause, errorMessage(cause)),
  });

/**
 * Serves the server requests of the MCP host bridge. The server runs the task, session, and
 * workflow tools with the caller that the runner sent, and reads saved owners for the browser
 * tools of the runner. A tool failure becomes the error payload of the bridge, so the runner
 * answers with the same bytes as one process did.
 */
export const createMcpServerRequestHandlers = ({
  bridgeService,
  workflowsService,
  routineTools,
  savedOwners,
  browserOwners,
}: CreateMcpServerRequestHandlersInput): McpServerRequestHandlers => {
  const runTool = ({
    toolName,
    workspaceId,
    body,
    caller,
  }: McpToolInvokeInput): Effect.Effect<unknown, McpHostBridgeError> => {
    const requested = forwardedWorkspace.safeParse(body).data?.workspaceId ?? null;
    if (requested !== workspaceId) {
      // A saved caller can list the sessions of another workspace.
      if (
        toolName === "odt_list_sessions" &&
        requested &&
        workspaceId &&
        caller &&
        !("rejected" in caller)
      )
        return savedOwners
          .resolve({ workspaceId, chain: caller })
          .pipe(
            Effect.andThen(() => bridgeService.invokeForwardedSessionTool(toolName, body, caller)),
          );
      return Effect.fail(
        new HostValidationError({
          field: "workspaceId",
          message: "The tool request does not match the caller workspace.",
        }),
      );
    }
    if (caller !== null && !odtToolTakesCaller(toolName))
      return Effect.fail(
        new HostValidationError({
          field: "caller",
          message: `${toolName} takes no caller. Update the server and the runner to the same OpenDucktor version.`,
        }),
      );
    if (toolName === "odt_mcp_ready") return bridgeService.ready(body);
    if (toolName === "odt_list_routines") return routineTools.list(savedOwners, body, caller);
    if (toolName === "odt_list_workspaces") return bridgeService.listWorkspaces(body);
    if (isOdtSessionToolName(toolName) || isOdtSubagentToolName(toolName))
      return bridgeService.invokeForwardedSessionTool(toolName, body, caller);
    if (isOdtWorkflowDesignerToolName(toolName))
      return workflowsService.invokeForwarded(toolName, body, caller);
    return bridgeService.invokeForwarded(toolName, body, caller);
  };
  return {
    "mcp.toolInvoke": (input) =>
      runTool(input).pipe(
        Effect.map((payload) => ({
          status: "ok" as const,
          // SAFETY: each tool result passed its response schema, which describes a JSON value.
          payload: payload as JSONType,
        })),
        Effect.catch(toToolError),
      ),
    "routine.toolPrepare": (input) =>
      routineTools.prepare(savedOwners, input).pipe(
        Effect.map(({ proposal, review }) => ({
          status: "ok" as const,
          // SAFETY: the proposal passed its schema, which describes a JSON value.
          proposal: proposal as JSONType,
          review,
        })),
        Effect.catch(toToolError),
      ),
    "routine.toolCommit": (input) =>
      routineTools.commit(savedOwners, input).pipe(
        // SAFETY: the result passed its response schema, which describes a JSON value.
        Effect.map((payload) => ({ status: "ok" as const, payload: payload as JSONType })),
        Effect.catch(toToolError),
      ),
    "owner.read": (input) =>
      input.subject === "caller"
        ? savedOwners
            .resolve({ workspaceId: input.workspaceId, chain: input.caller })
            .pipe(Effect.map((owner) => ({ owner: ownerFields(owner) })))
        : browserOwners
            .requireOwner(input.owner, input.operation, input.draft)
            .pipe(Effect.as({ owner: null })),
  };
};
