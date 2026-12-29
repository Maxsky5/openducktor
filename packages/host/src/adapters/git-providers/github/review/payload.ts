import { z } from "zod";
import { errorMessage, HostValidationError } from "../../../../effect/host-errors";

export const optionalTextSchema = z.string().nullable().optional();
export const actorSchema = z
  .object({
    login: optionalTextSchema,
    avatarUrl: optionalTextSchema,
  })
  .nullable()
  .optional();
export const pageInfoSchema = z.discriminatedUnion("hasNextPage", [
  z.object({ hasNextPage: z.literal(true), endCursor: z.string().min(1) }),
  z.object({ hasNextPage: z.literal(false), endCursor: z.string().nullable() }),
]);

export const toNullableText = (value: string | null | undefined): string | null =>
  value && value.trim().length > 0 ? value : null;

const zodIssueField = (cause: z.ZodError, fieldPrefix?: string): string => {
  const path = cause.issues[0]?.path;
  const parts = [...(fieldPrefix ? [fieldPrefix] : []), ...(path ?? [])];
  return parts.length > 0 ? parts.join(".") : "payload";
};

export const parseGithubJson = <Schema extends z.ZodType>(
  payload: string,
  responseLabel: string,
  schema: Schema,
  fieldPrefix?: string,
): z.output<Schema> => {
  try {
    return schema.parse(JSON.parse(payload));
  } catch (cause) {
    throw new HostValidationError({
      field: cause instanceof z.ZodError ? zodIssueField(cause, fieldPrefix) : "payload",
      message: `Failed to parse GitHub ${responseLabel} response: ${errorMessage(cause)}`,
      cause,
    });
  }
};
