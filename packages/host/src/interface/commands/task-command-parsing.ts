import { z } from "zod";
import { HostValidationError } from "../../effect/host-errors";
import {
  commandInputStringSchema,
  type CommandInputRecord,
  requireRecord,
  requireString,
} from "./command-inputs";
import type { PullRequestUpsertInput } from "../../application/tasks/task-inputs";

const invalidInput = (message: string, field?: string): HostValidationError =>
  new HostValidationError({
    message,
    field,
  });

/** The value of a parsed part of a command input. A failure names the part. */
export const requireValid = <T>(
  result: z.ZodSafeParseResult<T>,
  label: string,
  field: string,
): T => {
  if (result.success) return result.data;
  throw invalidInput(`${label} is invalid: ${result.error.message}`, field);
};

export const parseRequiredBoolean = (
  result: z.ZodSafeParseResult<boolean>,
  label: string,
): boolean => {
  if (!result.success) {
    throw invalidInput(`${label} must be a boolean.`, label);
  }

  return result.data;
};

export const parseRequiredMarkdown = (
  result: z.ZodSafeParseResult<string>,
  label: string,
): string => {
  if (!result.success || !result.data.trim()) {
    throw invalidInput(`${label} markdown cannot be empty.`, label);
  }

  return result.data.trim();
};

export const parsePullRequestContent = (
  result: z.ZodSafeParseResult<CommandInputRecord>,
): PullRequestUpsertInput["content"] => {
  const record = requireRecord(result, "task_pull_request_upsert input.input");
  const title = requireString(commandInputStringSchema.safeParse(record.title), "input.title");
  const body = commandInputStringSchema.safeParse(record.body);
  if (!body.success) {
    throw invalidInput("input.body is required.", "input.body");
  }

  return { title, body: body.data };
};
