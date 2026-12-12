import {
  type HostCommandArgs as ContractHostCommandArgs,
  type HostCommandInputRecord,
  hostCommandInputRecordSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { configValidationError, toPayloadValue } from "../../config/config-validation-message";
import { HostValidationError } from "../../effect/host-errors";

const invalidInput = (message: string, field?: string): HostValidationError =>
  new HostValidationError({
    message,
    field,
  });

export const commandInputRecordSchema = hostCommandInputRecordSchema;
export const commandInputStringSchema = z.string();
export const commandInputOptionalStringSchema = z.union([z.string(), z.null(), z.undefined()]);
export const commandInputOptionalBooleanSchema = z.union([z.boolean(), z.null(), z.undefined()]);
export type CommandInputRecord = HostCommandInputRecord;
export type HostCommandArgs = ContractHostCommandArgs;

export const requireRecord = (
  result: z.ZodSafeParseResult<CommandInputRecord>,
  label: string,
): CommandInputRecord => {
  if (!result.success) {
    throw invalidInput(`${label} must be an object.`, label);
  }

  return result.data;
};

export const requireString = (result: z.ZodSafeParseResult<string>, label: string): string => {
  if (!result.success || result.data.trim().length === 0) {
    throw invalidInput(`${label} is required.`, label);
  }

  return result.data.trim();
};

export const requireStringPreservingWhitespace = (
  result: z.ZodSafeParseResult<string>,
  label: string,
): string => {
  if (!result.success || result.data.trim().length === 0) {
    throw invalidInput(`${label} is required.`, label);
  }

  return result.data;
};

export const optionalString = (
  result: z.ZodSafeParseResult<string | null | undefined>,
  label: string,
): string | undefined => {
  if (!result.success) {
    throw invalidInput(`${label} must be a string when provided.`, label);
  }
  if (result.data === undefined || result.data === null) return undefined;

  const trimmed = result.data.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const optionalBoolean = (
  result: z.ZodSafeParseResult<boolean | null | undefined>,
  label: string,
): boolean | undefined => {
  if (!result.success) {
    throw invalidInput(`${label} must be a boolean when provided.`, label);
  }

  return result.data ?? undefined;
};

/** The error of a command input that its contract schema refused. It names the command. */
const invalidCommandInput = (command: string, error: z.ZodError) =>
  new HostValidationError({
    field: command,
    // Readable issues, such as `✖ Unrecognized key: "refresh"`, instead of their JSON.
    message: `${command} input is invalid: ${z.prettifyError(error)}`,
    cause: error,
  });

/** Parses one command input with its contract schema. A failure names the command. */
export const parseCommandInput = <Schema extends z.ZodType>(
  schema: Schema,
  args: HostCommandArgs,
  command: string,
): z.output<Schema> => {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  throw invalidCommandInput(command, parsed.error);
};

/** `parseCommandInput` for a handler that returns an Effect. */
export const decodeCommandInput = <Schema extends z.ZodType>(
  schema: Schema,
  args: HostCommandArgs,
  command: string,
): Effect.Effect<z.output<Schema>, HostValidationError> => {
  const parsed = schema.safeParse(args);
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail(invalidCommandInput(command, parsed.error));
};

export const requireNoArgs = (command: string, args: HostCommandArgs): void => {
  if (args === undefined) return;

  requireRecord(commandInputRecordSchema.safeParse(args), `${command} input`);
  if (Object.keys(args).length > 0) {
    throw new HostValidationError({
      message: `${command} does not accept arguments.`,
      field: "args",
      details: { command },
    });
  }
};

export const requireObjectArgs = (
  command: string,
  args: HostCommandArgs,
  key: string,
): CommandInputRecord => {
  const record =
    args === undefined
      ? undefined
      : requireRecord(commandInputRecordSchema.safeParse(args), `${command} input`);
  if (record === undefined || !(key in record)) {
    throw new HostValidationError({
      message: `${command} expects argument '${key}'.`,
      field: key,
      details: { command },
    });
  }

  return record;
};

export const requireParsedInput = <Output>(
  schema: z.ZodType<Output>,
  record: CommandInputRecord,
  key: string,
): Output => {
  const rawInput = record[key];
  const result = schema.safeParse(rawInput);
  if (!result.success) {
    throw configValidationError(result.error, toPayloadValue(rawInput));
  }

  return result.data;
};
