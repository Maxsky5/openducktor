import { changeSchema } from "../../ports/server-instance-port";
import {
  routineRefSchema,
  runnerIdSchema,
  runnerTokenIssuedSchema,
  remotePairingCodeSchema,
  workspaceSessionRefInputSchema,
} from "@openducktor/contracts";
import { z } from "zod";

const ownerCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pair") }),
  z.strictObject({ type: z.literal("stop-pairing") }),
  z.strictObject({ type: z.literal("token-create"), targetRunnerId: runnerIdSchema.optional() }),
  z.strictObject({ type: z.literal("token-revoke"), tokenId: z.uuid() }),
]);
export type ServerOwnerCommand = z.infer<typeof ownerCommandSchema>;

export const localRequestSchema = z.union([
  ownerCommandSchema,
  z.strictObject({ type: z.literal("identify") }),
  z.strictObject({
    type: z.literal("change"),
    change: changeSchema,
  }),
  z.strictObject({ type: z.literal("routine-blocking-session"), routine: routineRefSchema }),
  z.strictObject({ type: z.literal("session-busy"), session: workspaceSessionRefInputSchema }),
]);
export type LocalRequest = z.infer<typeof localRequestSchema>;
export const localReplySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("identified"), instanceId: z.uuid() }),
  z.strictObject({
    type: z.literal("pairing"),
    serverUrl: z.string().min(1),
    code: remotePairingCodeSchema,
    expiresAt: z.iso.datetime(),
  }),
  z.strictObject({ type: z.literal("issued"), issued: runnerTokenIssuedSchema }),
  z.strictObject({ type: z.literal("done") }),
  z.strictObject({
    type: z.literal("routine-blocking-session"),
    blocking: z.strictObject({ sessionId: z.string().min(1), title: z.string() }).nullable(),
  }),
  z.strictObject({ type: z.literal("session-busy"), busy: z.boolean() }),
  z.strictObject({ type: z.literal("error"), message: z.string().min(1) }),
]);
export type LocalReply = z.infer<typeof localReplySchema>;
