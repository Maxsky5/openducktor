import { readWorkspaceSessionChildren } from "./sqlite-side-chat-links";
import { transferSessionOwners } from "./sqlite-runtime-session-owners";
import { family } from "./sqlite-transfer-family";
import { rebind, type TransferCommit } from "./sqlite-transfer-commit";
import {
  transferCleanupStatusSchema,
  transferProblemSchema,
  type TransferMove,
  type TransferOwner,
} from "@openducktor/contracts";

import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";

import { HostValidationError } from "../../effect/host-errors";
import { runnerTransfers as moves, type HostDatabaseSession } from "./sqlite-host-database-schema";

import type { SqliteHostDatabaseProvider } from "./sqlite-task-repository-context";

const invalid = (message: string) => new HostValidationError({ message });
const key = (owner: TransferOwner) => (owner.kind === "task" ? owner.taskId : owner.sessionId);
const byOwner = (o: TransferOwner) =>
  and(eq(moves.workspaceId, o.workspaceId), eq(moves.ownerKind, o.kind), eq(moves.ownerId, key(o)));
const undecided = (id: string) => and(eq(moves.moveId, id), isNull(moves.decision));
const savedMove = (row: typeof moves.$inferSelect): TransferMove => {
  const { workspaceId, moveId, sourceRunnerId, targetRunnerId, phase, decision } = row;
  const cleanup: TransferMove["cleanup"] = [];
  if (row.sourceCleanup)
    cleanup.push({
      runnerId: sourceRunnerId,
      ...transferCleanupStatusSchema.parse(row.sourceCleanup),
    });
  if (row.targetCleanup)
    cleanup.push({
      runnerId: targetRunnerId,
      ...transferCleanupStatusSchema.parse(row.targetCleanup),
    });
  return {
    workspaceId,
    moveId,
    sourceRunnerId,
    targetRunnerId,
    phase,
    decision,
    cleanup,
    problem: row.failure ? transferProblemSchema.parse(row.failure) : null,
    active: [],
    held: [],
    ...(row.ownerKind === "task"
      ? { kind: "task", taskId: row.ownerId }
      : { kind: "workspace_session", sessionId: row.ownerId }),
  };
};
export const createTransferStore = (database: SqliteHostDatabaseProvider) => {
  const transaction = <A, E>(use: (tx: HostDatabaseSession) => Effect.Effect<A, E>) =>
    database("transfer", (db) => db.transaction("transfer", use));
  return {
    requireTaskNotMoving: (task: { workspaceId: string; taskId: string }) =>
      database("transfer.admission", (db) =>
        Effect.gen(function* () {
          const [move] = yield* db.execute(
            (d) =>
              d
                .select({ id: moves.moveId })
                .from(moves)
                .where(and(byOwner({ ...task, kind: "task" }), isNull(moves.decision)))
                .limit(1),
            "transfer.admission",
          );
          if (move)
            return yield* invalid(
              "This task is moving. Cancel the move before making this change.",
            );
        }),
      ),
    family: (owner: TransferOwner) => transaction((tx) => family(tx, owner)),
    sessionOwners: (runnerId: string, ids: string[]) =>
      database("transfer.owners", (db) => transferSessionOwners(db, runnerId, ids)),
    list: (workspaceId?: string) =>
      database("transfer.list", (db) =>
        db
          .execute(
            (d) =>
              d
                .select()
                .from(moves)
                .where(workspaceId ? eq(moves.workspaceId, workspaceId) : undefined),
            "transfer.list",
          )
          .pipe(
            Effect.flatMap((rows) =>
              Effect.forEach(rows, (row) =>
                Effect.gen(function* () {
                  const move = savedMove(row);
                  if (move.kind === "workspace_session" && move.decision && move.cleanup.length) {
                    const links = yield* readWorkspaceSessionChildren(db, {
                      workspaceId: move.workspaceId,
                      sessionId: move.sessionId,
                    });
                    move.childSessionIds = links.flatMap(({ child }) =>
                      child.kind === "workspace_session" ? [child.sessionId] : [],
                    );
                  }
                  return move;
                }),
              ),
            ),
          ),
      ),
    begin: (m: TransferMove) =>
      transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.execute(
            (d) =>
              d
                .delete(moves)
                .where(
                  and(
                    byOwner(m),
                    isNotNull(moves.decision),
                    isNull(moves.sourceCleanup),
                    isNull(moves.targetCleanup),
                  ),
                ),
            "transfer.retire",
          );
          yield* tx.execute(
            (d) =>
              d.insert(moves).values({
                moveId: m.moveId,
                workspaceId: m.workspaceId,
                ownerKind: m.kind,
                ownerId: key(m),
                sourceRunnerId: m.sourceRunnerId,
                targetRunnerId: m.targetRunnerId,
                phase: m.phase,
              }),
            "transfer.begin",
          );
        }),
      ),
    advance: (m: TransferMove) =>
      transaction((tx) =>
        Effect.gen(function* () {
          const status = { remaining: [], problem: null };
          const rows = yield* tx.execute(
            (d) =>
              d
                .update(moves)
                .set({ phase: m.phase, sourceCleanup: status, targetCleanup: status })
                .where(undecided(m.moveId))
                .returning(),
            "transfer.advance",
          );
          if (!rows.length) return yield* invalid("The move has ended.");
        }),
      ),
    decide: (m: TransferMove, commit?: TransferCommit) =>
      transaction((tx) =>
        Effect.gen(function* () {
          const [row] = yield* tx.execute(
            (d) =>
              d
                .update(moves)
                .set({ decision: m.decision, failure: m.problem })
                .where(undecided(m.moveId))
                .returning(),
            "transfer.decide",
          );
          if (!row) return yield* invalid("Another operation decided this move.");
          if (commit) yield* rebind(tx, m, commit);
          return savedMove(row);
        }),
      ),
    acknowledge: (
      m: TransferMove,
      side: "source" | "target",
      status: z.infer<typeof transferCleanupStatusSchema> | null,
    ) =>
      transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.execute(
            (d) =>
              d
                .update(moves)
                .set(side === "source" ? { sourceCleanup: status } : { targetCleanup: status })
                .where(and(eq(moves.moveId, m.moveId), isNotNull(moves.decision))),
            "transfer.acknowledge",
          );
          yield* tx.execute(
            (d) =>
              d
                .delete(moves)
                .where(
                  and(
                    eq(moves.moveId, m.moveId),
                    eq(moves.decision, "committed"),
                    isNull(moves.sourceCleanup),
                    isNull(moves.targetCleanup),
                  ),
                ),
            "transfer.finish",
          );
        }),
      ),
  };
};
