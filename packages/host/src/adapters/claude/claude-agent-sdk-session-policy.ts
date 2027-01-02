import {
  type ClaudePolicyFields,
  isWorkflowDesignerSessionScope,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
} from "@openducktor/contracts";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { type RuntimeSessionScope, withAgentSessionTitle } from "@openducktor/core";
import { Effect } from "effect";
import { errorMessage, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { INIT_TIMEOUT_MS, toClaudeServiceError } from "./claude-agent-sdk-utils";
import { loadClaudeTodos } from "./claude-agent-sdk-todos";
import type {
  ClaudeSessionInput,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import type { ClaudeTranscriptReadOwner } from "./claude-transcript-read-owner";
import { withTimeout } from "../../infrastructure/with-timeout";

export const requireClaudeSessionScope = (
  scope: RuntimeSessionScope | undefined,
  action: string,
): Effect.Effect<RuntimeSessionScope, HostValidationError> =>
  scope
    ? Effect.succeed(scope)
    : Effect.fail(
        new HostValidationError({
          field: "sessionScope",
          message: `Cannot ${action} without Claude session context.`,
        }),
      );

export type ClaudeSessionLaunchInput = {
  claudePolicy?: ClaudePolicyFields | null;
  externalSessionId: string;
  options: Pick<Options, "forkSession" | "resume" | "sessionId">;
  parentExternalSessionId?: string;
  forkSourceWorkingDirectory?: string;
  /**
   * Adds CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1 so the bundled CLI classifies the
   * transcript tail and starts its hidden continuation turn.
   */
  resumeInterruptedTurn?: boolean;
  preserveNativeSettings?: boolean;
  /**
   * Reconciles the durable session title with the runtime. A failed update must not
   * fail the attach, because the next attach can retry it.
   */
  reconcileTitle?: boolean;
  /**
   * Reads the goal that Claude restores from the transcript as soon as the session exists, so the
   * read runs while Claude starts.
   */
  restoreGoal?: boolean;
  /** Opens a saved session that Claude did not save. This must not move its activity time. */
  reopens?: boolean;
  startedMessage: string;
  title?: string;
};

/** A launch that creates a session. The other launches attach to an existing one. */
export const isNewClaudeSessionLaunch = (launch: ClaudeSessionLaunchInput): boolean =>
  !launch.options.resume ||
  launch.options.forkSession === true ||
  launch.forkSourceWorkingDirectory !== undefined;

export const loadClaudeSessionLaunchState = (
  input: ClaudeSessionInput,
  launch: ClaudeSessionLaunchInput,
  policy: CreateClaudeAgentSdkServiceInput["launchPolicy"],
  reader: ClaudeTranscriptReadOwner,
) =>
  Effect.gen(function* () {
    const claudePolicy =
      isNewClaudeSessionLaunch(launch) || input.sessionScope.subagent
        ? yield* policy.resolve({
            role: input.sessionScope.kind === "workflow" ? input.sessionScope.role : null,
          })
        : null;
    const initialTodos = launch.options.resume
      ? yield* loadClaudeTodos(
          {
            ...input,
            workingDirectory: launch.forkSourceWorkingDirectory ?? input.workingDirectory,
            externalSessionId: launch.options.resume,
          },
          { reader },
        ).pipe(
          Effect.mapError((cause) => toClaudeServiceError("claudeRuntime.loadSessionTodos", cause)),
        )
      : [];
    return { claudePolicy, initialTodos };
  });

export const freshClaudeSessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  ...sessionPresentation("Started", scope),
  options: { sessionId: externalSessionId },
});

/** Claude saves a session at its first message, so a session without one starts with its old ID. */
export const reopenedClaudeSessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
): ClaudeSessionLaunchInput => ({
  ...freshClaudeSessionLaunch(scope, externalSessionId),
  reopens: true,
});

export const resumedClaudeSessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  ...(scope.kind === "repository"
    ? {
        ...withAgentSessionTitle({ startedMessage: "Resumed session" }, scope),
        reconcileTitle: true,
      }
    : sessionPresentation("Resumed", scope)),
  options: { resume: externalSessionId },
  restoreGoal: true,
});

export const importedClaudeSessionLaunch = (
  externalSessionId: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  options: { resume: externalSessionId },
  preserveNativeSettings: true,
  startedMessage: "Imported session",
});

/**
 * Relaunches a stored Claude session with the interrupted-turn resume switch.
 * The working directory, role, model, system prompt, and session identity stay unchanged.
 */
export const continuedClaudeSessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  ...sessionPresentation("Continued", scope),
  options: { resume: externalSessionId },
  resumeInterruptedTurn: true,
  restoreGoal: true,
});

export const forkedClaudeSessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
  parentExternalSessionId: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  parentExternalSessionId,
  ...sessionPresentation("Forked", scope),
  options: { resume: parentExternalSessionId, forkSession: true, sessionId: externalSessionId },
});

export const forkedClaudeReplySessionLaunch = (
  scope: RuntimeSessionScope,
  externalSessionId: string,
  forkSourceWorkingDirectory: string,
): ClaudeSessionLaunchInput => ({
  externalSessionId,
  forkSourceWorkingDirectory,
  ...sessionPresentation("Forked", scope),
  options: { resume: externalSessionId },
});

export const usesClaudeWorkflowsMcp = (scope: RuntimeSessionScope) =>
  !scope.subagent && isWorkflowDesignerSessionScope(scope);

export const requireClaudeOpenDucktorMcpForScope = async (
  scope: RuntimeSessionScope,
  query: Pick<Query, "mcpServerStatus">,
  input: { externalSessionId: string; runtimeId: string },
): Promise<void> => {
  if (scope.kind !== "repository") {
    return;
  }
  const serverNames = usesClaudeWorkflowsMcp(scope)
    ? ["openducktor", ODT_WORKFLOWS_MCP_SERVER_NAME]
    : ["openducktor"];
  const statuses = await withTimeout(
    query.mcpServerStatus(),
    INIT_TIMEOUT_MS,
    `Timed out while checking the OpenDucktor MCP server for Claude session '${input.externalSessionId}'.`,
  );
  for (const serverName of serverNames) {
    const status = statuses.find((entry) => entry.name === serverName);
    if (status?.status === "connected") continue;
    const statusDescription = status
      ? `${status.status}${status.error ? ` (${status.error})` : ""}`
      : "missing";
    throw new HostOperationError({
      operation: "claudeRuntime.requireOpenDucktorMcp",
      message: `OpenDucktor MCP server '${serverName}' is not connected for repository Claude session '${input.externalSessionId}': ${statusDescription}.`,
      details: {
        externalSessionId: input.externalSessionId,
        runtimeId: input.runtimeId,
        mcpServer: serverName,
        status: status?.status ?? "missing",
      },
    });
  }
};

/**
 * Makes Claude ask before each `openducktor_workflows` call that the session mode would approve.
 * Claude applies this server override only in `bypassPermissions` and `auto` modes, so the
 * `permissions.ask` rules of the session prompt there too. `dontAsk` mode and
 * `permissions.denyInsteadOfPrompting` still deny the call.
 */
export const requireClaudeWorkflowsApprovalPrompts = async (
  query: Pick<Query, "setMcpPermissionModeOverride">,
  input: { externalSessionId: string; runtimeId: string },
): Promise<void> => {
  try {
    await withTimeout(
      query.setMcpPermissionModeOverride(ODT_WORKFLOWS_MCP_SERVER_NAME, "default"),
      INIT_TIMEOUT_MS,
      "Claude Code did not answer the MCP permission mode request.",
    );
  } catch (cause) {
    throw new HostOperationError({
      operation: "claudeRuntime.requireWorkflowsApproval",
      message: `Claude Code cannot make Workflow designer session '${input.externalSessionId}' ask before it publishes or deletes workflows or changes shared roles: ${errorMessage(cause)}. Run \`claude update\`, then open the session again.`,
      cause,
      details: {
        externalSessionId: input.externalSessionId,
        runtimeId: input.runtimeId,
        mcpServer: ODT_WORKFLOWS_MCP_SERVER_NAME,
      },
    });
  }
};

const sessionPresentation = (
  action: "Continued" | "Forked" | "Resumed" | "Started",
  scope: RuntimeSessionScope,
) =>
  withAgentSessionTitle(
    {
      startedMessage: `${action} ${scope.kind === "repository" ? "repository" : scope.role} session`,
    },
    scope,
  );
