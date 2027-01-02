import type { RunnerForgetPreview } from "@openducktor/contracts";
import { and, eq, or, sql, type AnyColumn } from "drizzle-orm";
import { Clock, Effect } from "effect";
import { releaseRunner } from "../../domain/routines/routine-decisions";
import { runnerFailure } from "../../application/runners/runner-failure";
import { HostInvariantError, HostValidationError } from "../../effect/host-errors";
import {
  agentSessionTurns as turns,
  runtimeHandoffs as handoffs,
  sessionSnoozes as snoozes,
  sideChats,
  tasks,
  taskSessions,
  workspaceSessions as chats,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import {
  runnerJournalCursors as cursors,
  runnerRegistrationTokens as tokens,
  runners,
  workspaceRunners,
} from "./sqlite-host-settings-schema";
import { deleteRunnerModelSettings } from "./sqlite-model-settings-store";
import { sessionMessageQueues as queues } from "./sqlite-session-message-queue-schema";
import { routines } from "./sqlite-routine-schema";
import { readRoutines, saveRoutineChange } from "./sqlite-routine-store";
import { bumpCatalogRevision } from "./sqlite-shared-settings-database";

const requireRevoked = (session: HostDatabaseSession, runnerId: string) =>
  Effect.gen(function* () {
    const [runner] = yield* session.execute(
      (db) => db.select().from(runners).where(eq(runners.runnerId, runnerId)),
      "runner.requireRevoked",
    );
    if (!runner) return yield* runnerFailure(runnerId, "runner_unknown");
    if (runner.kind !== "remote" || runner.revokedAtMs === null)
      return yield* new HostValidationError({
        field: "targetRunnerId",
        message: "Only a revoked remote runner can be forgotten. Revoke its access first.",
      });
  });

/** Matches a side chat or snooze whose task conversation started on this runner. */
const startedOn = (
  runnerId: string,
  table: { workspaceId: AnyColumn; taskId: AnyColumn },
  chatKey: AnyColumn,
) => sql`exists (
  select 1 from ${taskSessions}
  where ${taskSessions.runnerId} = ${runnerId}
    and ${taskSessions.workspaceId} = ${table.workspaceId}
    and ${taskSessions.taskId} = ${table.taskId}
    and ${taskSessions.role} = json_extract(${chatKey}, '$.role')
    and ${taskSessions.runtimeKind} = json_extract(${chatKey}, '$.first.runtimeKind')
    and ${taskSessions.externalSessionId} = json_extract(${chatKey}, '$.first.externalSessionId')
    and ${taskSessions.workingDirectory} = json_extract(${chatKey}, '$.first.workingDirectory')
)`;

const placedOn = (runnerId: string) =>
  or(eq(tasks.runnerId, runnerId), eq(tasks.pendingRunnerId, runnerId));

export const previewRunnerRemoval = (session: HostDatabaseSession, runnerId: string) =>
  Effect.gen(function* () {
    yield* requireRevoked(session, runnerId);
    const [counts] = yield* session.execute(
      (db) =>
        db.values<[workspaces: number, tasks: number, sessions: number]>(sql`select
          (select count(*) from (
            select ${workspaceRunners.workspaceId} from ${workspaceRunners} where ${eq(workspaceRunners.runnerId, runnerId)}
            union select ${tasks.workspaceId} from ${tasks} where ${placedOn(runnerId)}
            union select ${taskSessions.workspaceId} from ${taskSessions} where ${eq(taskSessions.runnerId, runnerId)}
            union select ${chats.workspaceId} from ${chats} where ${eq(chats.runnerId, runnerId)}
          )),
          (select count(*) from ${tasks} where ${placedOn(runnerId)}),
          (select count(*) from ${chats} where ${eq(chats.runnerId, runnerId)})
            + (select count(*) from ${taskSessions} where ${eq(taskSessions.runnerId, runnerId)}
              and not exists (
                select 1 from ${handoffs} where ${and(
                  eq(handoffs.runnerId, taskSessions.runnerId),
                  eq(handoffs.workspaceId, taskSessions.workspaceId),
                  eq(handoffs.taskId, taskSessions.taskId),
                  eq(handoffs.targetRuntime, taskSessions.runtimeKind),
                  eq(handoffs.targetSessionId, taskSessions.externalSessionId),
                )}
              ))`),
      "runner.previewRemoval",
    );
    if (!counts)
      return yield* new HostInvariantError({
        invariant: "runner.previewRemoval",
        message: "Could not count the records of this runner.",
      });
    const [workspaces, placed, sessions] = counts;
    return { workspaces, tasks: placed, sessions } satisfies RunnerForgetPreview;
  });

/** Takes the runner away from its Routines. The active ones are paused and need another runner. */
const releaseRoutines = (session: HostDatabaseSession, runnerId: string) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const [runner] = yield* session.execute(
      (db) => db.select().from(runners).where(eq(runners.runnerId, runnerId)),
      "runner.remove",
    );
    const name = runner?.displayName ?? runnerId;
    for (const routine of yield* readRoutines(session, eq(routines.runnerId, runnerId))) {
      const change = yield* Effect.fromResult(releaseRunner(routine, name, now));
      const ref = { workspaceId: routine.workspaceId, routineId: routine.id };
      yield* saveRoutineChange(session, ref, change, now);
    }
  });

/**
 * Deletes a revoked runner and every record that refers to it. Tasks stay and become unassigned.
 * The foreign keys refuse the last statement if a reference to the runner remains.
 */
export const removeRunner = (session: HostDatabaseSession, runnerId: string) =>
  Effect.gen(function* () {
    yield* requireRevoked(session, runnerId);
    const run = (use: Parameters<typeof session.execute>[0]) =>
      session.execute(use, "runner.remove");
    // These keys name the task sessions, so they go before the sessions. A workspace session
    // takes its own side chats, snoozes and handoffs with it.
    yield* run((db) =>
      db.delete(sideChats).where(startedOn(runnerId, sideChats, sideChats.childKey)),
    );
    yield* run((db) => db.delete(snoozes).where(startedOn(runnerId, snoozes, snoozes.chatKey)));
    for (const table of [queues, handoffs, turns, taskSessions, chats, workspaceRunners, cursors])
      yield* run((db) => db.delete(table).where(eq(table.runnerId, runnerId)));
    yield* run((db) =>
      db.update(tasks).set({ runnerId: null }).where(eq(tasks.runnerId, runnerId)),
    );
    yield* run((db) =>
      db.update(tasks).set({ pendingRunnerId: null }).where(eq(tasks.pendingRunnerId, runnerId)),
    );
    yield* deleteRunnerModelSettings(session, runnerId);
    yield* releaseRoutines(session, runnerId);
    yield* run((db) => db.delete(tokens).where(eq(tokens.targetRunnerId, runnerId)));
    yield* run((db) => db.delete(runners).where(eq(runners.runnerId, runnerId)));
    yield* bumpCatalogRevision(session);
  });
