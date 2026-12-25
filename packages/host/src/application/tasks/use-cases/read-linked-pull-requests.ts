import type { PullRequest } from "@openducktor/contracts";
import { Effect, Fiber, type Scope } from "effect";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import type { WorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";

/** Each GitHub read is one `gh` process, so a slow machine must not run many of them at once. */
const LINK_READ_CONCURRENCY = 6;

const readLinkedPullRequest = (
  { repoConfig, pullRequests, providerId }: WorkspacePullRequestPass,
  linkedPullRequest: PullRequest,
) =>
  Effect.gen(function* () {
    yield* requirePullRequestProviderMatch({
      configuredProviderId: providerId,
      linkedProviderId: linkedPullRequest.providerId,
    });
    const updated = yield* pullRequests.refresh({ repoConfig, linkedPullRequest });
    yield* requirePullRequestProviderMatch({
      configuredProviderId: providerId,
      linkedProviderId: updated.record.providerId,
    });
    return updated;
  });

type LinkedPullRequestRead = ReturnType<typeof readLinkedPullRequest>;
type LinkedPullRequestFiber = Fiber.Fiber<
  Effect.Success<LinkedPullRequestRead>,
  Effect.Error<LinkedPullRequestRead>
>;

/**
 * Reads linked pull requests a few at a time for a caller that takes the results in order. The
 * returned function waits for the read of one link, and a failed read fails only there. It starts
 * the reads of the next links, so a read never starts many links before the caller takes it.
 * Equal links share one read, so two tasks of a pull request get the same state.
 */
export const readLinkedPullRequests = (
  pass: WorkspacePullRequestPass,
  links: readonly PullRequest[],
): ((
  index: number,
) => Effect.Effect<
  Effect.Success<LinkedPullRequestRead>,
  Effect.Error<LinkedPullRequestRead>,
  Scope.Scope
>) => {
  const started: LinkedPullRequestFiber[] = [];
  const byLink = new Map<string, LinkedPullRequestFiber>();
  return (index) =>
    Effect.gen(function* () {
      // The first read runs alone. It fills the caches of the provider once, and a provider that
      // refuses or does not answer gets one request.
      const end = index === 0 ? 1 : index + LINK_READ_CONCURRENCY;
      for (const link of links.slice(started.length, end)) {
        const key = JSON.stringify([
          link.providerId,
          link.repositoryIdentity,
          link.number,
          link.url,
        ]);
        const read =
          byLink.get(key) ?? (yield* Effect.forkScoped(readLinkedPullRequest(pass, link)));
        byLink.set(key, read);
        started.push(read);
      }
      const read = started[index];
      if (!read) return yield* Effect.die(new Error(`No linked pull request at ${index}.`));
      return yield* Fiber.join(read);
    });
};
