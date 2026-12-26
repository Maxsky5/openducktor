import type { PullRequest } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import type { WorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";

/**
 * GitHub allows 100 requests at the same time but recommends serial requests, and each read is one
 * `gh` process. Three reads keep both small.
 */
const LINK_READ_CONCURRENCY = 3;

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

/** The caller holds the task mutation gate, so the end of its scope does not wait for the stop. */
const startRead = (pass: WorkspacePullRequestPass, link: PullRequest) =>
  Effect.acquireRelease(Effect.forkDetach(readLinkedPullRequest(pass, link)), (read) =>
    Effect.sync(() => read.interruptUnsafe()),
  );

/**
 * Reads linked pull requests a few at a time for a caller that takes the results in order. The
 * returned function waits for the read of one link, and a failed read fails only there.
 *
 * The first read runs alone. It fills the caches of the provider once, and a provider that refuses
 * or does not answer gets one request. A merged task can close slowly, so the links after it are
 * read again when the caller asks for them.
 */
export const readLinkedPullRequests = (
  pass: WorkspacePullRequestPass,
  links: readonly PullRequest[],
) => {
  const reads: Effect.Success<ReturnType<typeof startRead>>[] = [];
  let runsAlone = true;
  return (index: number) =>
    Effect.gen(function* () {
      const end = index + (runsAlone ? 1 : LINK_READ_CONCURRENCY);
      for (const link of links.slice(reads.length, end)) reads.push(yield* startRead(pass, link));
      const read = reads[index];
      if (!read) return yield* Effect.die(new Error(`No linked pull request at ${index}.`));
      const updated = yield* Fiber.join(read);
      runsAlone = updated.record.state === "merged";
      if (runsAlone) for (const older of reads.splice(index + 1)) older.interruptUnsafe();
      return updated;
    });
};
