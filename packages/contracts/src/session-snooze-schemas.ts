import { z } from "zod";
import { agentChatRefSchema } from "./agent-chat-handoff-schemas";

const epochMsSchema = z.number().int().nonnegative();

/**
 * One snoozed conversation. A task conversation keeps its first handoff member as its key, so a
 * runtime handoff keeps the snooze. A `null` wake time snoozes indefinitely. Every snooze wakes
 * early when the session needs the user.
 */
export const sessionSnoozeSchema = z.strictObject({
  chat: agentChatRefSchema,
  snoozedAt: epochMsSchema,
  wakeAt: epochMsSchema.nullable(),
});
export type SessionSnooze = z.infer<typeof sessionSnoozeSchema>;

/** Snoozes a conversation and replaces its earlier snooze. The wake time must be in the future. */
export const sessionSnoozeSetSchema = z.strictObject({
  chat: agentChatRefSchema,
  wakeAt: epochMsSchema.nullable(),
});
export type SessionSnoozeSet = z.infer<typeof sessionSnoozeSetSchema>;

/** Ends the snooze of a conversation. A conversation without a snooze stays unchanged. */
export const sessionSnoozeWakeSchema = z.strictObject({ chat: agentChatRefSchema });
export type SessionSnoozeWake = z.infer<typeof sessionSnoozeWakeSchema>;

export const SESSION_SNOOZE_FUTURE_TIME_MESSAGE = "Pick a time in the future.";
