import type { ZodType } from "zod";

/** The value of a JSON text, or null when the text is not JSON or does not match the schema. */
export const parseJsonWith = <Value>(
  schema: ZodType<Value>,
  text: string | null | undefined,
): Value | null => {
  if (!text) return null;
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
};
