import type { SDKMessage, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  type ClaudeUserToolResultIngress,
  parseClaudeUserToolResultIngress,
} from "./claude-agent-sdk-ingress-schemas";

const claudeUserTurnSchema = z.looseObject({
  isReplay: z.boolean().optional(),
  isSynthetic: z.boolean().optional(),
  origin: z.looseObject({ kind: z.string().optional() }).optional(),
  shouldQuery: z.boolean().optional(),
});

type ClaudeUserTurn = Extract<SDKMessage, { type: "result" | "user" }> | SessionStoreEntry;

export const isClaudeWakeUserMessage = (
  message: Extract<SDKMessage, { type: "user" }>,
  parsed: ClaudeUserToolResultIngress,
): boolean =>
  parsed.turnOriginKind !== "human" &&
  message.shouldQuery !== false &&
  parsed.parent_tool_use_id === null &&
  parsed.toolResults.length === 0;

/** Parses a non-human user frame while idle so peer hand-back replay frames can start the reply timer. */
export const parseClaudePeerWakeUserMessage = (
  message: SDKMessage,
  foregroundTurnActive: boolean,
): { parsed: ClaudeUserToolResultIngress; isWake: boolean } | undefined => {
  if (
    message.type !== "user" ||
    message.origin === undefined ||
    message.origin.kind === "human" ||
    foregroundTurnActive
  ) {
    return undefined;
  }
  const parsed = parseClaudeUserToolResultIngress(message);
  return { parsed, isWake: isClaudeWakeUserMessage(message, parsed) };
};

export const readClaudeTurnOriginKind = (message: ClaudeUserTurn): string | undefined => {
  const parsed = claudeUserTurnSchema.safeParse(message);
  if (!parsed.success || parsed.data.shouldQuery === false || parsed.data.isReplay === true) {
    return undefined;
  }
  return parsed.data.origin?.kind;
};

export const isClaudeHumanUserMessage = (message: ClaudeUserTurn): boolean => {
  const parsed = claudeUserTurnSchema.safeParse(message);
  if (!parsed.success || parsed.data.isSynthetic === true || parsed.data.shouldQuery === false) {
    return false;
  }
  const originKind = parsed.data.origin?.kind;
  return originKind === undefined || originKind === "human";
};
