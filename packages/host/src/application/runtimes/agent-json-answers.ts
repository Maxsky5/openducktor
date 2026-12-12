import {
  agentJsonAnswerNameSchema,
  type AgentJsonAnswerName,
} from "@openducktor/contracts/runner-link";
import { NAMING_ANSWER_SCHEMAS } from "@openducktor/workflows";
import type { z } from "zod";

/**
 * The answer schemas of the JSON generations that cross the runner link. A Zod schema cannot
 * cross it, so the server sends the name of the schema, and the runner generates with the schema
 * of that name.
 */
export const AGENT_JSON_ANSWERS = {
  "naming.title": NAMING_ANSWER_SCHEMAS.title,
  "naming.branch": NAMING_ANSWER_SCHEMAS.branch,
  "naming.branch_and_title": NAMING_ANSWER_SCHEMAS.branch_and_title,
} satisfies Record<AgentJsonAnswerName, z.ZodType>;

/** The name of a registered answer schema, or null when the schema has no name. */
export const agentJsonAnswerNameOf = (answerSchema: z.ZodType): AgentJsonAnswerName | null =>
  agentJsonAnswerNameSchema.options.find((name) => AGENT_JSON_ANSWERS[name] === answerSchema) ??
  null;
