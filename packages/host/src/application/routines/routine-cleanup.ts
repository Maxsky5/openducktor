import type {
  RoutineRef,
  WorkspaceSession,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { errorMessage, type HostError, toHostOperationError } from "../../effect/host-errors";
import type { RoutineStorePort } from "../../ports/routine-store-port";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { observeOnlineRunner } from "../runners/observe-online-runner";
import type { WorkspaceSessionUpdatedPublisher } from "../workspaces/workspace-session-persistence-callbacks";
import type { WorkspaceSessionService } from "../workspaces/workspace-session-service";
import type { RoutineError } from "./routine-error";

export type RoutineCleanupDependencies = {
  registry: RunnerRegistryPort;
  store: Pick<RoutineStorePort, "listOpenSessions" | "markCleanedUp" | "change">;
  sessions: Pick<WorkspaceSessionStorePort, "get">;
  archives: Pick<WorkspaceSessionService, "archiveFinished" | "hasUnfinishedWork">;
  /** The sessions of the other local hosts, which only they see. */
  peerWork: Pick<ServerInstancePort["work"], "isSessionBusy">;
  /** Reads the last commit of the merged pull request of a session, or null. */
  readMergedHead: (
    workspaceId: string,
    session: WorkspaceSession,
  ) => Effect.Effect<string | null, HostError>;
  isSnoozed: (ref: { workspaceId: string; sessionId: string }) => boolean;
  publishSession: WorkspaceSessionUpdatedPublisher;
  publish: (ref: RoutineRef) => void;
};

/** Tells if this host sees a reason to keep a session open: work, planned work, or a snooze. */
export const isSessionBusy = (
  deps: Pick<RoutineCleanupDependencies, "registry" | "sessions" | "archives" | "isSnoozed">,
  session: WorkspaceSessionRefInput,
): Effect.Effect<boolean, RoutineError> =>
  Effect.gen(function* () {
    if (deps.isSnoozed(session)) return true;
    const { runnerId } = yield* deps.sessions.get(session);
    const busy = yield* observeOnlineRunner(
      deps.registry,
      { runnerId, workspaceId: session.workspaceId },
      deps.archives
        .hasUnfinishedWork(session)
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "routines.sessionWork"))),
    );
    return busy === true;
  });

/**
 * Archives the sessions of a Routine above the number that it keeps, newest first. It leaves a
 * session that works, waits, or is snoozed on any local host, and a session on an offline runner,
 * for a later run. It archives each session at most once, so a session that the user restored stays.
 * It saves the last failure on the Routine, and a later success clears it. It publishes the Routine
 * only after a change.
 */
export const cleanUpRoutineSessions = (
  deps: RoutineCleanupDependencies,
  ref: RoutineRef,
  sessionsToKeep: number,
) =>
  Effect.gen(function* () {
    const { workspaceId } = ref;
    let hasArchived = false;
    const archive = (run: { id: string; sessionId: string }) =>
      Effect.gen(function* () {
        const session = { workspaceId, sessionId: run.sessionId };
        const hasOtherWork = deps.peerWork.isSessionBusy(session);
        if (deps.isSnoozed(session) || (yield* hasOtherWork)) return;
        const { runnerId } = yield* deps.sessions.get(session);
        const archived = yield* observeOnlineRunner(
          deps.registry,
          { runnerId, workspaceId },
          deps.archives
            .archiveFinished({
              ...session,
              // Work can start in another host while the archive checks the worktree.
              hasOtherWork,
              readMergedHead: (record) => deps.readMergedHead(workspaceId, record),
            })
            .pipe(Effect.mapError((cause) => toHostOperationError(cause, "routines.cleanup"))),
        );
        if (!archived) return;
        hasArchived = true;
        yield* deps.store.markCleanedUp(run.id, yield* Clock.currentTimeMillis);
        yield* deps.publishSession(workspaceId, archived);
      });
    const open = yield* deps.store.listOpenSessions(ref);
    let failure: string | null = null;
    for (const run of open.slice(sessionsToKeep)) {
      if (run.cleanedUpAt !== null) continue;
      const result = yield* Effect.result(archive(run));
      if (result._tag === "Failure") failure = errorMessage(result.failure);
    }
    const { change } = yield* deps.store.change(ref, yield* Clock.currentTimeMillis, (routine) =>
      Effect.succeed(
        routine.cleanupFailure === failure ? null : { routine: { cleanupFailure: failure } },
      ),
    );
    if (hasArchived || change) deps.publish(ref);
  });
