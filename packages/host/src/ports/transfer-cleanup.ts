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
const sessionItem = z.strictObject({
  kind: z.literal("session"),
  session: transferNativeSchema,
  digest,
});
const fileItem = z.strictObject({
  kind: z.literal("file"),
  key: transferFileSchema,
  localName: z.string(),
  digest: digest.nullable(),
});
const item = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("worktree"), gitDir: z.string().nullable() }),
  z.strictObject({
    kind: z.literal("branch"),
    name: z.string(),
    expectedTip: oid,
    previousTip: oid.nullable(),
    previouslyClaimed: z.boolean(),
  }),
  sessionItem,
  fileItem,
]);
const gitCleanupPlanSchema = z.strictObject({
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
/** The plan of a folder move. The sessions come before their folder. */
const folderCleanupPlanSchema = z.strictObject({
  kind: z.literal("folder"),
  folderPath: z.string().min(1),
  /** The entries that the source captured. Null on the target. */
  fingerprint: digest.nullable(),
  terminalIds: z.array(z.string()),
  pending: z.array(
    z
      .strictObject({
        item: z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("folder") }),
          sessionItem,
          fileItem,
        ]),
        state: z.enum(["intent", "owned"]),
      })
      .refine(({ item, state }) => state === "intent" || item.kind !== "file" || !!item.digest),
  ),
});
/** A stored plan without `kind` is a Git plan. */
export const cleanupPlanSchema = z.union([folderCleanupPlanSchema, gitCleanupPlanSchema]);
export type GitCleanupPlan = z.infer<typeof gitCleanupPlanSchema>;
export type FolderCleanupPlan = z.infer<typeof folderCleanupPlanSchema>;
export type CleanupPlan = z.infer<typeof cleanupPlanSchema>;
/** A planned item that both kinds of move have. */
export type SharedCleanupEntry = {
  item: z.infer<typeof sessionItem> | z.infer<typeof fileItem>;
  state: "intent" | "owned";
};
export const isFolderPlan = (plan: CleanupPlan): plan is FolderCleanupPlan => "kind" in plan;
/** The folder of the work that moves. */
export const planDirectory = (plan: CleanupPlan): string =>
  isFolderPlan(plan) ? plan.folderPath : plan.worktreePath;
export interface TransferCleanupStore {
  reservedSessionIds(): Effect.Effect<ReadonlySet<string>, HostError>;
  read(scope: TransferScope): Effect.Effect<CleanupPlan | null, HostError>;
  save(scope: TransferScope, plan: CleanupPlan): Effect.Effect<void, HostError>;
  clear(scope: TransferScope): Effect.Effect<void, HostError>;
}
