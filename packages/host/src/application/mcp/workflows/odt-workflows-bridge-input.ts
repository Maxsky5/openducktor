import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  ODT_WORKFLOW_DESIGNER_TOOL_SCHEMAS,
  type OdtToolErrorIssue,
  type OdtWorkflowDesignerToolInputs,
  type OdtWorkflowDesignerToolName,
} from "@openducktor/contracts";
import { type OdtCallerChain, type OdtRequestCaller } from "@openducktor/contracts/runner-link";
import { Data, Effect } from "effect";
import { type JSONType, z } from "zod";
import { HostValidationError } from "../../../effect/host-errors";
import type { RuntimeSessionOwner } from "../../../ports/workspace-session-store-port";
import type {
  ManagedCallerResolverError,
  SavedOwnerResolver,
} from "../../agent-sessions/saved-owner-resolver";
import { rejectedCallerError } from "../odt-mcp-bridge-tool-context";

/** A bridge body that the tool schema, the workspace, or the caller schema rejects. */
export class OdtWorkflowsInputError extends Data.TaggedError("OdtWorkflowsInputError")<{
  readonly code: "ODT_TOOL_INPUT_INVALID";
  readonly message: string;
  readonly details: { readonly toolName: OdtWorkflowDesignerToolName };
  readonly issues: readonly OdtToolErrorIssue[];
}> {}

/** The parsed bridge body of one tool: the tool input, the workspace, and the request caller. */
type OdtWorkflowsBridgeCall<Name extends OdtWorkflowDesignerToolName> = {
  readonly workspaceId: string;
  readonly caller: OdtRequestCaller;
  readonly input: OdtWorkflowDesignerToolInputs[Name];
};

// The body is JSON already. The tool input schema checks each field below.
const bridgeBodySchema = z.record(z.string(), z.unknown());
const workspaceFieldSchema = z.strictObject({ workspaceId: z.string().trim().min(1) });

const issuePathPartSchema = z.union([z.string(), z.number()]);

export const issuesOf = (error: z.ZodError): OdtToolErrorIssue[] =>
  error.issues.map(({ path, message, code }) => ({
    path: path.flatMap((part) => {
      const parsed = issuePathPartSchema.safeParse(part);
      return parsed.success ? [parsed.data] : [];
    }),
    message,
    code,
  }));

const inputError = (toolName: OdtWorkflowDesignerToolName, issues: OdtToolErrorIssue[]) =>
  new OdtWorkflowsInputError({
    code: "ODT_TOOL_INPUT_INVALID",
    message: `Invalid arguments for tool ${toolName}: ${issues
      .map(({ path, message }) => (path.length > 0 ? `${path.join(".")}: ${message}` : message))
      .join("; ")}. Fix the arguments and call the tool again.`,
    details: { toolName },
    issues,
  });

/**
 * Parses a bridge body: the strict tool input plus `workspaceId`, which the
 * `openducktor_workflows` server adds. The runner sends the caller beside the body; a caller that
 * failed to parse there adds its issues. Every problem of the call comes back in one error.
 */
export const parseWorkflowsBridgeBody = <Name extends OdtWorkflowDesignerToolName>(
  toolName: Name,
  body: JSONType,
  caller: OdtRequestCaller,
): Effect.Effect<OdtWorkflowsBridgeCall<Name>, OdtWorkflowsInputError> =>
  Effect.gen(function* () {
    const record = bridgeBodySchema.safeParse(body);
    if (!record.success) return yield* inputError(toolName, issuesOf(record.error));
    const { workspaceId, ...toolInput } = record.data;
    const fields = workspaceFieldSchema.safeParse({ workspaceId });
    const callerIssues = caller !== null && "rejected" in caller ? caller.rejected.issues : [];
    const input = ODT_WORKFLOW_DESIGNER_TOOL_SCHEMAS[toolName].input.safeParse(toolInput);
    if (!fields.success || callerIssues.length > 0 || !input.success)
      return yield* inputError(toolName, [
        ...(fields.success ? [] : issuesOf(fields.error)),
        ...callerIssues,
        ...(input.success ? [] : issuesOf(input.error)),
      ]);
    return { workspaceId: fields.data.workspaceId, caller, input: input.data };
  });

const callerDescription = (owner: RuntimeSessionOwner): string =>
  owner.kind === "task"
    ? `The calling session is the ${owner.role} session of task "${owner.taskId}".`
    : `The calling Workspace Session "${owner.sessionId}" has ${
        owner.roleSnapshotId === null ? "no role" : `the role "${owner.roleSnapshotId}"`
      }.`;

const designerCallerError = (toolName: OdtWorkflowDesignerToolName, reason: string) =>
  new HostValidationError<{ operation: string; toolName: OdtWorkflowDesignerToolName }>({
    field: "caller",
    message: `${toolName} needs a Workflow designer session. ${reason} Start a Workflow designer session in New Workspace Session or in the Chat panel of the workflow editor, then call the tool from that session.`,
    details: { operation: "odtWorkflows.requireDesignerCaller", toolName },
  });

/**
 * Requires that the root session of the caller is an active Workspace Session of the call
 * workspace with the built-in Workflow designer role, and returns its caller chain. The resolver
 * rejects archived sessions, sessions of other workspaces and runners, and unknown sessions.
 */
export const requireWorkflowDesignerCaller = (
  savedOwners: SavedOwnerResolver,
  toolName: OdtWorkflowDesignerToolName,
  workspaceId: string,
  caller: OdtRequestCaller,
): Effect.Effect<OdtCallerChain, ManagedCallerResolverError> => {
  const callerFailure = (error: ManagedCallerResolverError) =>
    error._tag === "HostValidationError" && error.field === "caller"
      ? designerCallerError(toolName, error.message)
      : error;
  if (caller === null)
    return Effect.fail(designerCallerError(toolName, "The call names no calling session."));
  if ("rejected" in caller) return Effect.fail(callerFailure(rejectedCallerError(caller)));
  return savedOwners.resolve({ workspaceId, chain: caller }).pipe(
    Effect.mapError(callerFailure),
    Effect.flatMap((owner) =>
      !owner.delegated &&
      owner.kind === "workspace" &&
      owner.roleSnapshotId === BUILTIN_WORKFLOW_DESIGNER_ROLE_ID
        ? Effect.succeed(caller)
        : Effect.fail(designerCallerError(toolName, callerDescription(owner))),
    ),
  );
};
