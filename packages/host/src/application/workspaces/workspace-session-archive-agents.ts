import type { AgentSessionLiveRef, WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import { backgroundStep } from "../operation-progress/background-operation-progress";

/** Check every live member before stopping any agent in the family. */
export const releaseWorkspaceSessionAgents = (
  {
    store,
    subagents,
    live,
  }: {
    store: Pick<WorkspaceSessionStorePort, "get">;
    subagents?: import("./workspace-session-service").WorkspaceSessionServiceDependencies["subagents"];
    live: Pick<AgentSessionLiveStateService, "read" | "stopSession" | "releaseSession">;
  },
  family: readonly WorkspaceSessionStoreRef[],
  session: WorkspaceSession,
  confirmStop: boolean,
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
    if (refs.length) {
      const running =
        liveSessions.some((member) => member.running) ||
        refs.some((ref) => subagents?.hasWork(ref));
      if (running && !confirmStop)
        return yield* new HostValidationError({
          message:
            family.length > 1
              ? "This session or a side chat is running. Confirm Stop to archive them together."
              : "This Workspace Session is running. Confirm Stop before archiving it.",
          field: "confirmStop",
        });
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
  });
