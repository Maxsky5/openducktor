import {
  isOdtRoutineToolName,
  isOdtSubagentToolName,
  isOdtWorkflowDesignerToolName,
  odtCallerSchema,
  type OdtRoutineChangeToolName,
} from "@openducktor/contracts";
import {
  type McpToolInvokeInput,
  odtToolTakesCaller,
  type OdtForwardedToolName,
  type OdtRequestCaller,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { type JSONType, z } from "zod";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { CallerChainResolver } from "../agent-sessions/caller-chain-resolver";
import { issuesOf } from "./workflows/odt-workflows-bridge-input";

const bridgeBodySchema = z.record(z.string(), z.json());
const workspaceIdSchema = z.string();
const detailsSchema = z.record(z.string(), z.json());

/** These tools act for the one live session that calls them. */
const needsLiveCaller = (toolName: string) =>
  isOdtSubagentToolName(toolName) || isOdtRoutineToolName(toolName);

/**
 * The runner part of a forwarded tool call. It takes the native caller out of the bridge body and
 * reads its caller chain from the live sessions. A caller that fails to parse or resolve goes to
 * the server as `rejected`, so the server reports it after the errors of the tool input, as one
 * process did. Other tools forward the body unchanged, so their strict schema refuses a `caller`.
 */
export const toForwardedToolCall = <Name extends OdtForwardedToolName | OdtRoutineChangeToolName>(
  callerChains: CallerChainResolver,
  toolName: Name,
  body: JSONType,
): Effect.Effect<Omit<McpToolInvokeInput, "toolName"> & { toolName: Name }, HostError> =>
  Effect.gen(function* () {
    const record = bridgeBodySchema.safeParse(body);
    const workspace = workspaceIdSchema.safeParse(record.success ? record.data.workspaceId : null);
    const workspaceId = workspace.success ? workspace.data : null;
    const designerTool = isOdtWorkflowDesignerToolName(toolName);
    if (needsLiveCaller(toolName) && (!record.success || !record.data.caller))
      return yield* new HostValidationError({
        field: "caller",
        message: `${toolName} requires a managed, live session. Reopen the calling session.`,
      });
    if (!record.success || !odtToolTakesCaller(toolName)) {
      return { toolName, workspaceId, body, caller: null };
    }
    const { caller: rawCaller, ...toolBody } = record.data;
    // A designer tool needs a caller. A task tool without one comes from a user client.
    if (rawCaller === undefined && !designerTool) {
      return { toolName, workspaceId, body: toolBody, caller: null };
    }
    // Only a session list can name a different workspace. Keep its saved caller on the startup checkout.
    let callerWorkspaceId = workspaceId;
    if (toolName === "odt_list_sessions" && toolBody.callerWorkspaceId !== undefined) {
      const startup = workspaceIdSchema.safeParse(toolBody.callerWorkspaceId);
      if (startup.success) {
        callerWorkspaceId = startup.data;
        delete toolBody.callerWorkspaceId;
      }
    }
    const caller = yield* requestCaller(callerChains, toolName, callerWorkspaceId ?? "", rawCaller);
    return { toolName, workspaceId: callerWorkspaceId, body: toolBody, caller };
  });

const requestCaller = (
  callerChains: CallerChainResolver,
  toolName: string,
  workspaceId: string,
  rawCaller: JSONType | undefined,
): Effect.Effect<OdtRequestCaller, HostError> => {
  const parsed = odtCallerSchema.safeParse(rawCaller);
  if (!parsed.success) {
    return Effect.succeed({
      rejected: {
        message: parsed.error.message,
        details: { operation: `${toolName}.parse_input` },
        issues: issuesOf(parsed.error).map((issue) => ({
          ...issue,
          path: ["caller", ...issue.path],
        })),
      },
    });
  }
  return callerChains
    .resolve({
      workspaceId,
      caller: parsed.data,
      ...(needsLiveCaller(toolName) && { requireLive: true }),
    })
    .pipe(
      Effect.catchTag("HostValidationError", (error) => {
        if (error.field !== "caller") return Effect.fail(error);
        const details = detailsSchema.safeParse(error.details);
        return Effect.succeed({
          rejected: {
            message: error.message,
            details: details.success ? details.data : {},
            issues: [],
          },
        });
      }),
    );
};
