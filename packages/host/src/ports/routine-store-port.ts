import type { RoutineRef, RoutineRunReason } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { RoutineChange, SavedRoutine, SavedRoutineRun } from "../domain/routines/routine";
import type { TaskStoreError } from "./task-repository-ports";

type Result<A, E = never> = Effect.Effect<A, E | TaskStoreError>;

/** Saves the Routines and their runs. A workspace removal deletes them. */
export type RoutineStorePort = {
  /** Reads the Routines of every workspace, also of closed workspaces. */
  listAll(): Result<SavedRoutine[]>;
  find(ref: RoutineRef): Result<SavedRoutine | null>;
  /** Saves a new Routine, unless its ID exists. Returns the saved Routine. */
  create(
    routine: Omit<SavedRoutine, "workspaceOpen" | "cleanupFailure">,
    createdAt: number,
  ): Result<SavedRoutine>;
  /**
   * Gives the committed Routine to `decide` in one write transaction, and saves the change that it
   * returns. Null changes nothing. Returns the Routine after the change, and the change. Two hosts that share the database thus never decide on the same
   * state. Each new run deletes the history above the limit, except the runs that
   * `listNewProblems`, the overlap rule, and the cleanup still read.
   */
  change<E>(
    ref: RoutineRef,
    at: number,
    decide: (routine: SavedRoutine) => Effect.Effect<RoutineChange | null, E>,
  ): Result<{ routine: SavedRoutine; change: RoutineChange | null }, E>;
  /** Deletes a Routine and its history. Returns false when it does not exist. */
  delete(ref: RoutineRef): Result<boolean>;
  /** The newest runs of a Routine, newest first. The default `limit` is the history limit. */
  listRuns(ref: RoutineRef, limit?: number): Result<SavedRoutineRun[]>;
  /**
   * The newest runs of one open workspace, or of all, by the time that the history shows, newest
   * first.
   */
  listHistory(workspaceId: string | null): Result<SavedRoutineRun[]>;
  /**
   * The missed and failed runs of `runIds` whose reason is new: no earlier run has it since the
   * last started run.
   */
  listNewProblems(routineId: string, runIds: readonly string[]): Result<SavedRoutineRun[]>;
  /** The newest run of each Routine, by Routine ID. */
  listLastRuns(): Result<Map<string, SavedRoutineRun>>;
  /** Each run that a host claimed and did not settle, of one Routine or of all. */
  listStarting(routineId?: string): Result<SavedRoutineRun[]>;
  /** The runs with a session that is not archived, newest first. */
  listOpenSessions(ref: RoutineRef): Result<(SavedRoutineRun & { sessionId: string })[]>;
  /** Settles a run that is still `starting`. Returns false when it has a result. */
  settleRun(
    runId: string,
    result: { result: "started"; reason: null } | { result: "failed"; reason: RoutineRunReason },
  ): Result<boolean>;
  /** Saves that the cleanup archived the session of a run. */
  markCleanedUp(runId: string, at: number): Result<void>;
};
