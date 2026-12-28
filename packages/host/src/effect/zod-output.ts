import { Effect } from "effect";
import type { z } from "zod";
import { errorMessage, HostValidationError } from "./host-errors";

export const parseAdapterOutput = <Output, Input>(
  schema: Pick<z.ZodType<Output>, "parse">,
  value: Input,
  operation: string,
): Effect.Effect<Output, HostValidationError<{ operation: string }>> =>
  Effect.try({
    try: () => schema.parse(value),
    catch: (cause) =>
      new HostValidationError({
        message: errorMessage(cause),
        cause,
        details: { operation },
      }),
  });
