import {
  agentSessionModelSelectionSchema,
  ROUTINE_HISTORY_LIMIT,
  ROUTINE_RUN_HISTORY_LIMIT,
  type RoutineRef,
  routineScheduleSchema,
} from "@openducktor/contracts";
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import { HostResourceError, HostValidationError } from "../../effect/host-errors";
import {
  type RoutineChange,
  type SavedRoutine,
  type SavedRoutineRun,
  savedRoutineRunReasonSchema,
} from "../../domain/routines/routine";
import type { RoutineStorePort } from "../../ports/routine-store-port";
import { workspaceSessions, type HostDatabaseSession } from "./sqlite-host-database-schema";
import { workspaceRemovals, workspaces } from "./sqlite-host-settings-schema";
import { routineRuns, routines } from "./sqlite-routine-schema";
import type { SqliteHostDatabaseProvider } from "./sqlite-task-repository-context";

type SettingsColumns = Pick<
  typeof routines.$inferInsert,
  | "name"
  | "prompt"
  | "schedule"
  | "model"
  | "runnerId"
  | "workLocation"
  | "targetBranch"
  | "targetRemote"
  | "customAgentRoleId"
  | "sessionsToKeep"
>;

const settingsColumns = ({ targetBranch, ...settings }: SavedRoutine["settings"]) =>
  ({
    ...settings,
    targetBranch: targetBranch.branch,
    targetRemote: targetBranch.remote ?? null,
  }) satisfies SettingsColumns;

const routineSelection = {
  routine: routines,
  closed: workspaces.closed,
  removal: workspaceRemovals.workspaceId,
};

type RoutineRow = {
  routine: typeof routines.$inferSelect;
  closed: boolean;
  removal: string | null;
};

const invalidRow = (cause: unknown) =>
  new HostValidationError({
    message: "A saved Routine is invalid. Check the host database.",
    cause,
  });

const decodeRoutine = ({ routine, closed, removal }: RoutineRow) =>
  Effect.try({
    try: (): SavedRoutine => ({
      id: routine.id,
      workspaceId: routine.workspaceId,
      workspaceOpen: !closed && removal === null,
      settings: {
        name: routine.name,
        prompt: routine.prompt,
        schedule: routineScheduleSchema.parse(routine.schedule),
        model: agentSessionModelSelectionSchema.parse(routine.model),
        runnerId: routine.runnerId,
        workLocation: routine.workLocation,
        targetBranch: {
          branch: routine.targetBranch,
          ...(routine.targetRemote !== null && { remote: routine.targetRemote }),
        },
        customAgentRoleId: routine.customAgentRoleId,
        sessionsToKeep: routine.sessionsToKeep,
      },
      state: routine.state,
      nextRunAt: routine.nextRunAt,
      cleanupFailure: routine.cleanupFailure,
    }),
    catch: invalidRow,
  });

export const readRoutines = (session: HostDatabaseSession, condition?: SQL) =>
  session
    .execute((db) => {
      return db
        .select(routineSelection)
        .from(routines)
        .innerJoin(workspaces, eq(workspaces.workspaceId, routines.workspaceId))
        .leftJoin(workspaceRemovals, eq(workspaceRemovals.workspaceId, routines.workspaceId))
        .where(condition)
        .orderBy(routines.workspaceId, routines.name, routines.id);
    }, "routines.read")
    .pipe(Effect.flatMap((rows) => Effect.forEach(rows, decodeRoutine)));

const routineScope = ({ workspaceId, routineId }: RoutineRef) =>
  and(eq(routines.id, routineId), eq(routines.workspaceId, workspaceId));

const requireRoutine = (session: HostDatabaseSession, ref: RoutineRef) =>
  readRoutines(session, routineScope(ref)).pipe(
    Effect.flatMap(([routine]) =>
      routine
        ? Effect.succeed(routine)
        : Effect.fail(
            new HostResourceError({
              resource: ref.routineId,
              operation: "routines.find",
              message: "This Routine no longer exists. Read the Routines again.",
            }),
          ),
    ),
  );

const blockingSessions = alias(workspaceSessions, "blocking_sessions");

const runColumns = {
  id: routineRuns.id,
  routineId: routineRuns.routineId,
  trigger: routineRuns.trigger,
  dueAt: routineRuns.dueAt,
  createdAt: routineRuns.createdAt,
  result: routineRuns.result,
  reason: routineRuns.reason,
  sessionId: routineRuns.sessionId,
  startedAt: routineRuns.startedAt,
  cleanedUpAt: routineRuns.cleanedUpAt,
  savedSessionId: workspaceSessions.id,
  archivedAt: workspaceSessions.archivedAt,
  blockingId: blockingSessions.id,
  blockingArchivedAt: blockingSessions.archivedAt,
};

/**
 * The runs with their saved sessions and the sessions that blocked them. `createdAt` orders a
 * manual run among the due times.
 */
const selectRuns = (db: Parameters<Parameters<HostDatabaseSession["execute"]>[0]>[0]) =>
  db
    .select(runColumns)
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .leftJoin(
      workspaceSessions,
      and(
        eq(workspaceSessions.workspaceId, routines.workspaceId),
        eq(workspaceSessions.id, routineRuns.sessionId),
      ),
    )
    .leftJoin(
      blockingSessions,
      and(
        eq(blockingSessions.workspaceId, routines.workspaceId),
        eq(blockingSessions.id, sql`json_extract(${routineRuns.reason}, '$.blockingSessionId')`),
      ),
    )
    .$dynamic();
const newestFirst = [desc(routineRuns.createdAt), desc(routineRuns.dueAt)];

type RunRow = Awaited<ReturnType<typeof selectRuns>>[number];
const decodeRun = ({
  savedSessionId,
  archivedAt,
  blockingId,
  blockingArchivedAt,
  reason,
  ...run
}: RunRow) =>
  Effect.try({
    try: (): SavedRoutineRun => ({
      ...run,
      reason: reason === null ? null : savedRoutineRunReasonSchema.parse(reason),
      session: savedSessionId === null ? null : { archived: archivedAt !== null },
      blockingSession:
        blockingId === null ? null : { id: blockingId, archived: blockingArchivedAt !== null },
    }),
    catch: invalidRow,
  });

/**
 * Each run with its place among the notifications. `starts` counts the started runs that are not
 * older, so 0 is the time since the last started run. `repeat` is 1 for the first run with a reason
 * in the time between two started runs.
 */
const runPlaces = (routineId: string) => sql`(
  select id, result, starts,
    row_number() over (partition by starts, reason order by created_at_ms, due_at_ms) as repeat
  from (
    select *, sum(result = 'started') over (
      order by created_at_ms desc, due_at_ms desc rows unbounded preceding
    ) as starts
    from ${routineRuns} where routine_id = ${routineId}
  )
)`;

/**
 * Deletes the history above the limit. An older run stays while it starts or while its session is
 * not archived, because the overlap rule and the cleanup still read it. The last started run and
 * the first run with each problem since then stay too, because they stop a repeated notification.
 */
const pruneRuns = (session: HostDatabaseSession, routineId: string) =>
  session.execute(
    (db) =>
      db.delete(routineRuns).where(
        and(
          eq(routineRuns.routineId, routineId),
          sql`${routineRuns.result} != 'starting'`,
          sql`${routineRuns.id} not in (
            select id from ${routineRuns} where routine_id = ${routineId}
            order by created_at_ms desc, due_at_ms desc limit ${ROUTINE_RUN_HISTORY_LIMIT}
          )`,
          sql`not exists (
            select 1 from ${workspaceSessions}
            join ${routines} on ${routines.workspaceId} = ${workspaceSessions.workspaceId}
            where ${routines.id} = ${routineId}
              and ${workspaceSessions.id} = ${routineRuns.sessionId}
              and ${workspaceSessions.archivedAt} is null
          )`,
          sql`${routineRuns.id} not in (
            select id from ${runPlaces(routineId)}
            where (starts = 1 and result = 'started')
              or (starts = 0 and repeat = 1 and result in ('missed', 'failed'))
          )`,
        ),
      ),
    "routineRuns.prune",
  );

/** Saves a change of a Routine in the transaction that decided it. */
export const saveRoutineChange = (
  session: HostDatabaseSession,
  ref: RoutineRef,
  { routine, runs = [] }: RoutineChange,
  at: number,
) =>
  Effect.gen(function* () {
    if (routine) {
      const { settings, ...fields } = routine;
      yield* session.execute(
        (db) =>
          db
            .update(routines)
            .set({ ...fields, ...(settings && settingsColumns(settings)), updatedAt: at })
            .where(routineScope(ref)),
        "routines.update",
      );
    }
    if (runs.length === 0) return;
    const { routineId } = ref;
    yield* session.execute(
      (db) =>
        db.insert(routineRuns).values(runs.map((run) => ({ ...run, routineId, createdAt: at }))),
      "routineRuns.insert",
    );
    yield* pruneRuns(session, routineId);
  });

export const createSqliteRoutineStore = (
  withHostDatabase: SqliteHostDatabaseProvider,
): RoutineStorePort => {
  const readRuns = (
    operation: string,
    query: (runs: ReturnType<typeof selectRuns>) => PromiseLike<RunRow[]>,
  ) =>
    withHostDatabase(operation, (session) =>
      session
        .execute((db) => query(selectRuns(db)), operation)
        .pipe(Effect.flatMap((rows) => Effect.forEach(rows, decodeRun))),
    );
  return {
    listAll: () => withHostDatabase("routines.listAll", (session) => readRoutines(session)),
    find: (ref) =>
      withHostDatabase("routines.find", (session) =>
        readRoutines(session, routineScope(ref)).pipe(Effect.map(([routine]) => routine ?? null)),
      ),
    create: ({ id, workspaceId, settings, state, nextRunAt }, createdAt) =>
      withHostDatabase("routines.create", (session) =>
        session.transaction("routines.create", (transaction) =>
          transaction
            .execute(
              (db) =>
                db
                  .insert(routines)
                  .values({
                    id,
                    workspaceId,
                    ...settingsColumns(settings),
                    state,
                    nextRunAt,
                    createdAt,
                    updatedAt: createdAt,
                  })
                  .onConflictDoNothing({ target: routines.id }),
              "routines.insert",
            )
            .pipe(Effect.andThen(requireRoutine(transaction, { workspaceId, routineId: id }))),
        ),
      ),
    change: (ref, at, decide) =>
      withHostDatabase("routines.change", (session) =>
        session.transaction("routines.change", (transaction) =>
          Effect.gen(function* () {
            const current = yield* requireRoutine(transaction, ref);
            const change = yield* decide(current);
            if (!change) return { routine: current, change };
            yield* saveRoutineChange(transaction, ref, change, at);
            return { routine: { ...current, ...change.routine }, change };
          }),
        ),
      ),
    delete: (ref) =>
      withHostDatabase("routines.delete", (session) =>
        session.execute(
          (db) => db.delete(routines).where(routineScope(ref)).returning({ id: routines.id }),
          "routines.delete",
        ),
      ).pipe(Effect.map((rows) => rows.length > 0)),
    listRuns: (ref, limit = ROUTINE_RUN_HISTORY_LIMIT) =>
      readRuns("routineRuns.list", (runs) =>
        runs
          .where(routineScope(ref))
          .orderBy(...newestFirst)
          .limit(limit),
      ),
    listHistory: (workspaceId) =>
      readRuns("routineRuns.listHistory", (runs) =>
        runs
          .where(
            and(
              workspaceId === null ? undefined : eq(routines.workspaceId, workspaceId),
              sql`${routines.workspaceId} in (
                select ${workspaces.workspaceId} from ${workspaces}
                where ${workspaces.closed} = 0 and ${workspaces.workspaceId} not in (
                  select ${workspaceRemovals.workspaceId} from ${workspaceRemovals}
                )
              )`,
            ),
          )
          .orderBy(
            desc(sql`coalesce(${routineRuns.dueAt}, ${routineRuns.createdAt})`),
            desc(routineRuns.createdAt),
          )
          .limit(ROUTINE_HISTORY_LIMIT),
      ),
    listNewProblems: (routineId, runIds) =>
      readRuns("routineRuns.listNewProblems", (runs) =>
        runs
          .where(
            and(
              inArray(routineRuns.id, [...runIds]),
              sql`${routineRuns.id} in (
              select id from ${runPlaces(routineId)}
              where repeat = 1 and result in ('missed', 'failed')
            )`,
            ),
          )
          .orderBy(...newestFirst),
      ),
    listLastRuns: () =>
      readRuns("routineRuns.listLast", (runs) =>
        runs.where(
          sql`${routineRuns.id} = (
          select last.id from ${routineRuns} last where last.routine_id = ${routines.id}
          order by last.created_at_ms desc, last.due_at_ms desc limit 1
        )`,
        ),
      ).pipe(Effect.map((runs) => new Map(runs.map((run) => [run.routineId, run])))),
    listStarting: (routineId) =>
      readRuns("routineRuns.listStarting", (runs) =>
        runs.where(
          and(
            eq(routineRuns.result, "starting"),
            routineId === undefined ? undefined : eq(routineRuns.routineId, routineId),
          ),
        ),
      ),
    listOpenSessions: (ref) =>
      readRuns("routineRuns.listOpenSessions", (runs) =>
        runs
          .where(
            and(
              routineScope(ref),
              isNotNull(workspaceSessions.id),
              isNull(workspaceSessions.archivedAt),
            ),
          )
          .orderBy(...newestFirst),
      ).pipe(
        Effect.map((runs) =>
          runs.flatMap((run) =>
            run.sessionId === null ? [] : [{ ...run, sessionId: run.sessionId }],
          ),
        ),
      ),
    settleRun: (runId, settled) =>
      withHostDatabase("routineRuns.settle", (session) =>
        session.execute(
          (db) =>
            db
              .update(routineRuns)
              .set(settled)
              .where(and(eq(routineRuns.id, runId), eq(routineRuns.result, "starting")))
              .returning({ id: routineRuns.id }),
          "routineRuns.settle",
        ),
      ).pipe(Effect.map((rows) => rows.length > 0)),
    markCleanedUp: (runId, at) =>
      withHostDatabase("routineRuns.markCleanedUp", (session) =>
        session.execute(
          (db) => db.update(routineRuns).set({ cleanedUpAt: at }).where(eq(routineRuns.id, runId)),
          "routineRuns.markCleanedUp",
        ),
      ).pipe(Effect.asVoid),
  };
};
