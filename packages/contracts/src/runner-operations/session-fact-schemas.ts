import { z } from "zod";
import { agentModelSelectionSchema, agentSessionLiveRefSchema } from "../agent-session-schemas";
import { agentTurnOutcomeSchema } from "../agent-session-event-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The session fact journal. A runner detects the durable facts of its live sessions and sends each
// one as a journal frame. The server applies the facts in cursor order and acknowledges them.
// Each variant is a `z.object`, so `readWire` reads a fact of a newer runner as `newer`.

const nonEmptyStringSchema = z.string().trim().min(1);
const timeMsSchema = z.number().int().nonnegative();

/** The runtime accepted a user message. `titleText` is the text that can name the chat. */
const userMessageAcceptedFactSchema = z.object({
  kind: z.literal("user_message_accepted"),
  ref: agentSessionLiveRefSchema,
  userMessageId: nonEmptyStringSchema,
  userMessageHash: z.string(),
  startedAtMs: timeMsSchema,
  model: agentModelSelectionSchema.nullable(),
  titleText: z.string(),
  submissionId: nonEmptyStringSchema.optional(),
});

/**
 * A turn of the session ended. `turn` is null when the runner saw no accepted message of the run,
 * such as a run that started before the runner observed the session.
 */
const turnEndedFactSchema = z.object({
  kind: z.literal("turn_ended"),
  ref: agentSessionLiveRefSchema,
  completedAtMs: timeMsSchema,
  outcome: agentTurnOutcomeSchema,
  turn: z
    .object({
      userMessageId: nonEmptyStringSchema,
      durationMs: timeMsSchema,
      finalMessageId: nonEmptyStringSchema.nullable(),
      interruption: z.object({ messageId: nonEmptyStringSchema, message: z.string() }).nullable(),
    })
    .nullable(),
});

/** The root session of `rootRef` was active at `atMs`. */
const sessionActivityFactSchema = z.object({
  kind: z.literal("session_activity"),
  rootRef: agentSessionLiveRefSchema,
  atMs: timeMsSchema,
});

export const sessionFactSchema = z.discriminatedUnion("kind", [
  userMessageAcceptedFactSchema,
  turnEndedFactSchema,
  sessionActivityFactSchema,
]);
export type SessionFact = z.infer<typeof sessionFactSchema>;

export const SESSION_FACT_OPERATIONS = {
  /** Shows a failed save of a session fact as a fault of the session. */
  "sessionFacts.reportPersistenceFault": {
    input: z.strictObject({ ref: agentSessionLiveRefSchema, message: z.string() }),
    result: voidOperationResultSchema,
  },
  /** The cursor of the last fact that the runner journaled. */
  "journal.readCursor": {
    input: z.strictObject({}),
    result: z.strictObject({ cursor: z.number().int().nonnegative() }),
    access: "read",
  },
  /** The runner journals no more facts. The result is the cursor of its last fact. */
  "journal.seal": {
    input: z.strictObject({}),
    result: z.strictObject({ lastCursor: z.number().int().nonnegative() }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
