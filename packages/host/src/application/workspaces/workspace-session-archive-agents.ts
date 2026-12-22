import type { AgentSessionLiveRef, WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import type { SubagentCoordinator } from "../subagents/subagent-coordinator";
import { backgroundStep } from "../operation-progress/background-operation-progress";

export type ArchiveAgentDependencies = {
  store: Pick<WorkspaceSessionStorePort, "get">;
  subagents?: Pick<SubagentCoordinator, "hasWork" | "withOwnerCleanup">;
  live: Pick<AgentSessionLiveStateService, "read" | "stopSession" | "releaseSession">;
};

/** Reads the agents of a session and its side chats, and if one of them has work. */
export const readWorkspaceSessionAgents = (
  { store, subagents, live }: ArchiveAgentDependencies,
  family: readonly WorkspaceSessionStoreRef[],
  session: WorkspaceSession,
) =>
  Effect.gen(function* () {
    const refs: AgentSessionLiveRef[] = [];
    const liveSessions: { ref: AgentSessionLiveRef; running: boolean }[] = [];
    for (const member of family) {
      const owner = member.sessionId === session.id ? session : yield* store.get(member);
      if (!owner.externalSessionId) continue;
      const runtimeRef = {
        workspaceId: member.workspaceId,
        runnerId: owner.runnerId,
        runtimeKind: owner.runtimeKind,
        externalSessionId: owner.externalSessionId,
        workingDirectory: owner.executionTarget.workingDirectory,
      };
      refs.push(runtimeRef);
      const observed = yield* live.read(runtimeRef);
      if (observed.type === "live")
        liveSessions.push({
          ref: runtimeRef,
          running: hasSessionWork(observed.session),
        });
    }
    const running =
      liveSessions.some((member) => member.running) || refs.some((ref) => subagents?.hasWork(ref));
    return { refs, liveSessions, running };
  });

/**
 * Checks every live member before it stops any agent in the family. Without `confirmStop`, a
 * family with work is `busy` and keeps its agents.
 */
export const releaseWorkspaceSessionAgents = (
  dependencies: ArchiveAgentDependencies,
  family: readonly WorkspaceSessionStoreRef[],
  session: WorkspaceSession,
  confirmStop: boolean,
) =>
  Effect.gen(function* () {
    const { subagents, live } = dependencies;
    const { refs, liveSessions, running } = yield* readWorkspaceSessionAgents(
      dependencies,
      family,
      session,
    );
    if (running && !confirmStop) return "busy" as const;
    if (refs.length) {
      // An idle session keeps its agent process, so the archive also releases it.
      const release = backgroundStep(
        running
          ? { id: "session", label: "Stop agent work" }
          : { id: "session", label: "Close agent session" },
        Effect.forEach(
          liveSessions,
          ({ ref, running }) =>
            (running ? live.stopSession(ref) : Effect.void).pipe(
              Effect.andThen(live.releaseSession(ref)),
            ),
          { discard: true },
        ),
      );
      yield* subagents ? subagents.withOwnerCleanup(refs, release) : release;
    }
    return "released" as const;
  });
