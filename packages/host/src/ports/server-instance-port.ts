import {
  type RoutineRef,
  runnerIdSchema,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import { z } from "zod";
import type { TryGuard } from "./operation-guard-port";
import type { HostOperationError } from "../effect/host-errors";

export const changeSchema = z.discriminatedUnion("type", [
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

/** A session of an earlier run that stops a new run of its Routine. */
export type BlockingSession = { sessionId: string; title: string };

/**
 * The live sessions that only their own process sees. The answers cover the work of one process, so
 * a Routine asks each other process on the same data.
 */
export type PeerWorkReads<Failure> = {
  /** Finds a session of an earlier run of the Routine that still works or waits. */
  findBlockingSession(ref: RoutineRef): Effect.Effect<BlockingSession | null, Failure>;
  /** Tells if a session works, waits, is snoozed, or has more planned work. */
  isSessionBusy(ref: WorkspaceSessionRefInput): Effect.Effect<boolean, Failure>;
};

/** Local processes share committed data. They never dispatch work for each other. */
export type ServerInstancePort = {
  /** Asks the other processes. It fails when one of them runs but gives no answer. */
  work: PeerWorkReads<HostOperationError>;
  notify(change: CommittedChange): Effect.Effect<void>;
  tryGuard: TryGuard;
  isGuardHeld(key: readonly string[]): Effect.Effect<boolean, HostOperationError>;
};
