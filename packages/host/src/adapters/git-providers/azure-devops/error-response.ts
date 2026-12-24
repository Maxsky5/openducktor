import { Effect } from "effect";
import { z } from "zod";
import { parseJsonText, serverErrorText } from "../git-provider-fetch";

/** Azure DevOps answers with `message`. ASP.NET Web API, below it, answers with `Message`. */
const errorBodySchema = z.object({
  message: z.string().optional().catch(undefined),
  Message: z.string().optional().catch(undefined),
  typeKey: z.string().optional().catch(undefined),
});

type AzureDevOpsError = {
  /** The server message, which fits inside a sentence, or an empty string. */
  message: string;
  /** The server error type, such as `GitPullRequestNotFoundException`. */
  typeKey?: string | undefined;
};

/** Reads the message and the type of a failed response. */
export const readAzureDevOpsError = (response: Response): Effect.Effect<AzureDevOpsError> =>
  Effect.tryPromise(() => response.text()).pipe(
    // The HTTP status is the failure. An unreadable body only leaves out its detail.
    Effect.catch(() => Effect.succeed("")),
    Effect.map(parseErrorBody),
  );

const parseErrorBody = (text: string): AzureDevOpsError => {
  const body = errorBodySchema.safeParse(parseJsonText(text)).data;
  // An unknown body, such as plain text, still holds the only reason of the failure.
  return {
    message: serverErrorText(body?.message ?? body?.Message ?? text),
    typeKey: body?.typeKey,
  };
};
