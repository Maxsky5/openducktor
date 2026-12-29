import { describe, expect, test } from "bun:test";
import type { RepositoryGitProviderContext } from "@openducktor/contracts";
import { resolvePullRequestReviewAvailability } from "./pull-request-review-availability";

const READ_ERROR = "Could not load the current Git provider: connection failed";

const linkedPullRequest = (providerId: string) => ({
  providerId,
  number: 7,
  url: "https://example.com/pulls/7",
  state: "open" as const,
  createdAt: "2026-09-03T10:00:00.000Z",
  updatedAt: "2026-09-03T10:00:00.000Z",
});

const providerContext = (id: string, supportsPullRequestReview: boolean) =>
  ({
    descriptor: {
      id,
      label: id,
      description: `${id} provider.`,
      capabilities: { supportsPullRequests: true, supportsPullRequestReview },
    },
    config: { id, enabled: true, autoDetected: false },
    health: {
      providerId: id,
      enabled: true,
      available: true,
      executablePath: id,
      version: "1.0.0",
      authenticated: true,
      account: "test",
      repositoryMappingValid: true,
    },
  }) satisfies NonNullable<RepositoryGitProviderContext>;

describe("resolvePullRequestReviewAvailability", () => {
  test.each([
    ["provider refresh", providerContext("github", true)],
    ["initial provider read", undefined],
  ])("keeps review visible but unavailable when the %s fails", (_name, gitProviderContext) => {
    expect(
      resolvePullRequestReviewAvailability({
        gitProviderContext,
        gitProviderReadError: READ_ERROR,
        linkedPullRequest: linkedPullRequest("github"),
      }),
    ).toEqual({
      canShowPullRequestReview: true,
      hasLinkedPullRequest: true,
      unavailableReason: READ_ERROR,
    });
  });

  test("hides review for a linked Pull Request when the provider does not support review", () => {
    expect(
      resolvePullRequestReviewAvailability({
        gitProviderContext: providerContext("fake", false),
        gitProviderReadError: READ_ERROR,
        linkedPullRequest: linkedPullRequest("fake"),
      }),
    ).toEqual({
      canShowPullRequestReview: false,
      hasLinkedPullRequest: true,
      unavailableReason: null,
    });
  });
});
