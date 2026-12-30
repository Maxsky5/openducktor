import {
  transferGitSchema,
  transferFileSchema,
  transferNativeSchema,
  type TransferScope,
} from "@openducktor/contracts/runner-link";
import { z } from "zod";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const item = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("worktree"), gitDir: z.string().nullable() }),
  z.strictObject({
    kind: z.literal("branch"),
    name: z.string(),
    expectedTip: oid,
    previousTip: oid.nullable(),
    previouslyClaimed: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("session"), session: transferNativeSchema, digest }),
  z.strictObject({
    kind: z.literal("file"),
    key: transferFileSchema,
    localName: z.string(),
    digest: digest.nullable(),
  }),
]);
export const cleanupPlanSchema = z.strictObject({
  repoPath: z.string().min(1),
  worktreePath: z.string().min(1),
  git: transferGitSchema.nullable(),
  terminalIds: z.array(z.string()),
  pending: z.array(
    z
      .strictObject({ item, state: z.enum(["intent", "owned"]) })
      .refine(
        ({ item, state }) =>
          state === "intent" ||
          !((item.kind === "file" && !item.digest) || (item.kind === "worktree" && !item.gitDir)),
      ),
  ),
});
export type CleanupPlan = z.infer<typeof cleanupPlanSchema>;
export interface TransferCleanupStore {
  reservedSessionIds(): Effect.Effect<ReadonlySet<string>, HostError>;
  read(scope: TransferScope): Effect.Effect<CleanupPlan | null, HostError>;
  save(scope: TransferScope, plan: CleanupPlan): Effect.Effect<void, HostError>;
  clear(scope: TransferScope): Effect.Effect<void, HostError>;
}
