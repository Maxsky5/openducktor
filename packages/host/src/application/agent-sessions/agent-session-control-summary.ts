import {
  type AgentSessionControlSummary,
  type AgentSessionAuthorizedRoot,
  agentSessionControlSummarySchema,
} from "@openducktor/contracts";
import type { AgentSessionSummary } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentSessionControlLaunchSummary } from "../../ports/agent-session-live-adapter-port";

export const toStartedSessionRoot = (
  input: Pick<AgentSessionAuthorizedRoot, "runnerId" | "workspaceId" | "sessionScope">,
  summary: Pick<
    AgentSessionControlSummary,
    "runtimeKind" | "workingDirectory" | "externalSessionId"
  >,
): AgentSessionAuthorizedRoot => ({
  runnerId: input.runnerId,
  workspaceId: input.workspaceId,
  sessionScope: input.sessionScope,
  runtimeKind: summary.runtimeKind,
  workingDirectory: summary.workingDirectory,
  externalSessionId: summary.externalSessionId,
});

export const toAgentSessionControlSummary = (
  summary: AgentSessionSummary,
  runnerId: string,
  operation: string,
): Effect.Effect<AgentSessionControlSummary, HostValidationError<{ operation: string }>> =>
  Effect.try({
    try: () => {
      const control: AgentSessionControlSummary = {
        runnerId,
        externalSessionId: summary.externalSessionId,
        runtimeKind: summary.runtimeKind,
        workingDirectory: summary.workingDirectory,
        startedAt: summary.startedAt,
        status: summary.status,
      };
      if (summary.title !== undefined) {
        control.title = summary.title;
      }
      if (summary.firstTurnCompleted !== undefined) {
        control.firstTurnCompleted = summary.firstTurnCompleted;
      }
      if (summary.model !== undefined) control.model = summary.model;
      return agentSessionControlSummarySchema.parse(control);
    },
    catch: (cause) =>
      new HostValidationError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
        details: { operation },
      }),
  });

export const toAgentSessionControlLaunchSummary = (
  summary: AgentSessionSummary,
  runnerId: string,
  operation: string,
): Effect.Effect<AgentSessionControlLaunchSummary, HostValidationError<{ operation: string }>> =>
  toAgentSessionControlSummary(summary, runnerId, operation).pipe(
    Effect.map((controlSummary): AgentSessionControlLaunchSummary =>
      summary.mcpNotices && summary.mcpNotices.length > 0
        ? { ...controlSummary, mcpNotices: summary.mcpNotices }
        : controlSummary,
    ),
  );
