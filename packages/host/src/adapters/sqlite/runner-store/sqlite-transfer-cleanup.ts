import type { TransferScope } from "@openducktor/contracts/runner-link";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { cleanupPlanSchema, type TransferCleanupStore } from "../../../ports/transfer-cleanup";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import { transferCleanupPlans as plans } from "./sqlite-runner-store-schema";

const identity = (s: TransferScope) => ({
  workspaceId: s.workspaceId,
  ownerKind: s.kind,
  ownerId: s.kind === "task" ? s.taskId : s.sessionId,
  side: s.side,
  moveId: s.moveId,
});
const matches = (scope: TransferScope) =>
  and(
    eq(plans.workspaceId, scope.workspaceId),
    eq(plans.ownerKind, scope.kind),
    eq(plans.ownerId, identity(scope).ownerId),
    eq(plans.side, scope.side),
  );
const invalid = () =>
  new HostValidationError({
    message: "Transfer cleanup identity or content changed. Inspect the runner before retrying.",
  });
export const createTransferCleanupStore = (
  store: SqliteRunnerStoreManager,
): TransferCleanupStore => ({
  reservedSessionIds: () =>
    Effect.gen(function* () {
      const rows = yield* store.query("transfer.reservations", (db) => db.select().from(plans));
      const ids = new Set<string>();
      for (const row of rows) {
        const plan = cleanupPlanSchema.safeParse(row.cleanupPlan);
        if (!plan.success) return yield* invalid();
        for (const { item } of plan.data.pending)
          if (item.kind === "session") ids.add(item.session.id);
      }
      return ids;
    }),
  read: (s) =>
    Effect.gen(function* () {
      const [row] = yield* store.query("transfer.read", (db) =>
        db.select().from(plans).where(eq(plans.moveId, s.moveId)),
      );
      if (!row) return null;
      const parsed = cleanupPlanSchema.safeParse(row.cleanupPlan);
      if (
        !parsed.success ||
        row.workspaceId !== s.workspaceId ||
        row.ownerKind !== s.kind ||
        row.ownerId !== identity(s).ownerId ||
        row.side !== s.side
      )
        return yield* invalid();
      return parsed.data;
    }),
  save: (s, plan) =>
    Effect.gen(function* () {
      const parsed = cleanupPlanSchema.safeParse(plan);
      if (!parsed.success) return yield* invalid();
      const rows = yield* store.query("transfer.save", (db) =>
        db
          .insert(plans)
          .values({ ...identity(s), cleanupPlan: parsed.data })
          .onConflictDoUpdate({
            target: plans.moveId,
            set: { cleanupPlan: parsed.data },
            setWhere: matches(s)!,
          })
          .returning({ id: plans.moveId }),
      );
      if (!rows.length) return yield* invalid();
    }),
  clear: (s) =>
    store
      .query("transfer.clear", (db) =>
        db.delete(plans).where(and(eq(plans.moveId, s.moveId), matches(s))),
      )
      .pipe(Effect.asVoid),
});
