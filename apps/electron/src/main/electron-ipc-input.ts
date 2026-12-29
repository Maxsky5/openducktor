import type { z } from "zod";
import { ElectronValidationError, jsonIssues } from "../effect/electron-errors";

/** Returns the parsed renderer input, or throws the message of the IPC operation. */
export const parseIpcInput = <Output>(
  operation: string,
  field: string,
  message: string,
  parsed: z.ZodSafeParseResult<Output>,
): Output => {
  if (parsed.success) {
    return parsed.data;
  }
  throw new ElectronValidationError({
    operation,
    field,
    message,
    details: { issues: jsonIssues(parsed.error.issues) },
  });
};
