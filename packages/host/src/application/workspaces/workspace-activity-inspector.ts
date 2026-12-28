import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import { Effect } from "effect";
import { HostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import type { TerminalService } from "../terminals/terminal-service";

export type WorkspaceActivityBlocker = {
  kind: "agent-session" | "terminal";
  label: string;
};

export type WorkspaceActivityPort = {
  inspect(
    workspaceId: string,
  ): Effect.Effect<WorkspaceActivityBlocker[], HostOperationErrorAggregate>;
  releaseSessions(workspaceId: string): Effect.Effect<void, HostOperationErrorAggregate>;
};

const toHostOperationError = (operation: string, message: string, cause: unknown) =>
  new HostOperationError({
    operation,
    message,
    cause: cause instanceof Error ? cause : new Error(String(cause)),
  });

export const createWorkspaceActivityInspector = ({
  runnerId,
  agentSessionLiveStateService,
  subagents,
  terminalService,
}: {
  runnerId: RunnerIdSource;
  subagents?: Pick<
    import("../subagents/subagent-coordinator").SubagentCoordinator,
    "hasWork" | "withOwnerCleanup"
  >;
  agentSessionLiveStateService: Pick<AgentSessionLiveStateService, "list" | "releaseSession">;
  terminalService: Pick<TerminalService, "inspectWorkspaceActivity">;
}): WorkspaceActivityPort => ({
  inspect: (workspaceId) =>
    Effect.gen(function* () {
      const blockers: WorkspaceActivityBlocker[] = [];
      const sessions = yield* agentSessionLiveStateService
        .list({ runnerId: yield* readRunnerId(runnerId), workspaceId })
        .pipe(
          Effect.mapError((cause) =>
            toHostOperationError(
              "workspace.inspectAgentSessions",
              `Failed to inspect agent sessions for workspace ${workspaceId}. Stop the running work and retry.`,
              cause,
            ),
          ),
        );
      for (const session of sessions) {
        if (hasSessionWork(session) || subagents?.hasWork(session.ref)) {
          blockers.push({
            kind: "agent-session",
            label:
              session.activity === "idle"
                ? `agent session ${session.ref.externalSessionId} has active work`
                : `agent session ${session.ref.externalSessionId} is ${session.activity}`,
          });
        }
      }

      const terminalActivity = yield* terminalService
        .inspectWorkspaceActivity(workspaceId)
        .pipe(
          Effect.mapError((cause) =>
            toHostOperationError(
              "workspace.inspectTerminals",
              `Failed to inspect terminals for workspace ${workspaceId}. Close the affected terminals and retry.`,
              cause,
            ),
          ),
        );
      for (const terminalId of terminalActivity.activeTerminalIds) {
        blockers.push({
          kind: "terminal",
          label: `terminal ${terminalId} is running a command`,
        });
      }
      for (const terminalId of terminalActivity.unknownTerminalIds) {
        blockers.push({
          kind: "terminal",
          label: `terminal ${terminalId} activity cannot be verified`,
        });
      }

      return blockers;
    }),
  releaseSessions: (workspaceId) =>
    Effect.gen(function* () {
      const sessions = yield* agentSessionLiveStateService
        .list({ runnerId: yield* readRunnerId(runnerId), workspaceId })
        .pipe(
          Effect.mapError((cause) =>
            toHostOperationError(
              "workspace.releaseAgentSessions",
              `Failed to list agent sessions before removing workspace ${workspaceId}. Retry removal.`,
              cause,
            ),
          ),
        );
      const release = Effect.forEach(
        sessions,
        (session) =>
          agentSessionLiveStateService
            .releaseSession(session.ref)
            .pipe(
              Effect.mapError((cause) =>
                toHostOperationError(
                  "workspace.releaseAgentSessions",
                  `Failed to release agent session ${session.ref.externalSessionId} before removing workspace ${workspaceId}. Retry removal.`,
                  cause,
                ),
              ),
            ),
        { discard: true },
      );
      yield* subagents
        ? subagents.withOwnerCleanup(
            sessions.map((s) => s.ref),
            release,
          )
        : release;
    }),
});
