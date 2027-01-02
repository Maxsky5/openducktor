import { runnerIdSchema } from "@openducktor/contracts";
import type { Effect } from "effect";
import { z } from "zod";
import type { TryGuard } from "./operation-guard-port";
import type { HostOperationError } from "../effect/host-errors";

export const changeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("workspace_added"), workspaceId: z.string().min(1) }),
  z.strictObject({ type: z.literal("workspace_removed"), workspaceId: z.string().min(1) }),
  z.strictObject({ type: z.literal("registration"), runnerId: runnerIdSchema }),
  z.strictObject({ type: z.literal("cursor"), runnerId: runnerIdSchema }),
  z.strictObject({ type: z.literal("model_settings") }),
  z.strictObject({
    type: z.literal("binding"),
    runnerId: runnerIdSchema,
    workspaceId: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal("placement"),
    runnerId: runnerIdSchema,
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
  }),
]);
export type CommittedChange = z.infer<typeof changeSchema>;

/** Local processes share committed data. They never dispatch work for each other. */
export type ServerInstancePort = {
  notify(change: CommittedChange): Effect.Effect<void>;
  tryGuard: TryGuard;
  isGuardHeld(key: readonly string[]): Effect.Effect<boolean, HostOperationError>;
};
