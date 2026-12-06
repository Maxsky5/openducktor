import { z } from "zod";

const nodeErrorSchema = z.object({ code: z.string() }).passthrough();

/** True when a Node.js API failed with the error code `code`, such as `ENOENT`. */
export const hasErrorCode = (cause: unknown, code: string): boolean => {
  const parsed = nodeErrorSchema.safeParse(cause);
  return parsed.success && parsed.data.code === code;
};
