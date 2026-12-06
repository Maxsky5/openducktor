import { type PullRequestSearchItem, pullRequestSearchItemSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";

/** Checks the search rows of a provider: each needs a title and an http or https web URL. */
export const parsePullRequestSearchItems = (
  providerLabel: string,
  items: readonly PullRequestSearchItem[],
): Effect.Effect<PullRequestSearchItem[], HostValidationError> => {
  const parsed = pullRequestSearchItemSchema.array().safeParse(items);
  if (parsed.success) return Effect.succeed(parsed.data);
  const field = parsed.error.issues[0]?.path.slice(1).join(".") || "value";
  return Effect.fail(
    new HostValidationError({
      field: `pullRequest.${field}`,
      message: `${providerLabel} returned a pull request with an invalid ${field}. Retry the search.`,
      cause: parsed.error,
    }),
  );
};
