import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import {
  type AgentUserMessagePart,
  classifySystemSlashCommandInvocation,
  newSessionSystemCommandProblem,
} from "@openducktor/core";
import { Effect } from "effect";
import { errorMessage, HostValidationError } from "../../effect/host-errors";

/** Classifies the system slash command of message parts that the host parsed. */
export const classifySessionMessageSystemCommand = (parts: AgentSessionUserMessagePart[]) =>
  // SAFETY: Parsed parts never hold an explicit undefined field, which is the only difference
  // between the contract parts and the core parts.
  classifySystemSlashCommandInvocation(parts as AgentUserMessagePart[]);

/** Why a new session cannot start with message parts that the host parsed, or `null`. */
export const newSessionMessageProblem = (parts: AgentSessionUserMessagePart[]) =>
  // SAFETY: Parsed parts never hold an explicit undefined field, as above.
  newSessionSystemCommandProblem(parts as AgentUserMessagePart[]);

/** The goal command of a `/goal` message, or `null` for another message. */
export const sessionGoalCommandOf = (parts: AgentSessionUserMessagePart[]) =>
  Effect.try({
    try: () => {
      const invocation = classifySessionMessageSystemCommand(parts);
      return invocation.kind === "goal" ? invocation.command : null;
    },
    catch: (cause) =>
      new HostValidationError({ field: "parts", message: errorMessage(cause), cause }),
  });
