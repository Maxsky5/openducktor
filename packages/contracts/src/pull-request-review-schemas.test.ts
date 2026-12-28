import { describe, expect, test } from "bun:test";
import {
  pullRequestReviewActivitySchema,
  pullRequestReviewContextSchema,
} from "./pull-request-review-schemas";

const createActivityFields = () => ({
  id: "activity-1",
  author: "reviewer",
  authorAvatarUrl: null,
  body: "",
  patch: null,
  suggestionPatches: [],
  suggestionWarning: null,
  url: null,
  createdAt: "2026-07-10T08:00:00Z",
  updatedAt: null,
  path: null,
  line: null,
  threadId: null,
  isResolved: null,
});

describe("pullRequestReviewActivitySchema", () => {
  test.each(["approved", "changes_requested", "commented", "dismissed"] as const)(
    "accepts a bodyless review with the %s outcome",
    (reviewOutcome) => {
      expect(
        pullRequestReviewActivitySchema.parse({
          ...createActivityFields(),
          source: "review",
          reviewOutcome,
        }),
      ).toEqual({
        ...createActivityFields(),
        source: "review",
        reviewOutcome,
      });
    },
  );

  test.each(["comment", "review_thread"] as const)(
    "accepts a %s activity without a review outcome",
    (source) => {
      expect(pullRequestReviewActivitySchema.parse({ ...createActivityFields(), source })).toEqual({
        ...createActivityFields(),
        source,
      });
    },
  );

  test("rejects a review without an outcome", () => {
    expect(() =>
      pullRequestReviewActivitySchema.parse({ ...createActivityFields(), source: "review" }),
    ).toThrow();
  });

  test.each(["comment", "review_thread"] as const)(
    "rejects reviewOutcome on a %s activity",
    (source) => {
      expect(() =>
        pullRequestReviewActivitySchema.parse({
          ...createActivityFields(),
          source,
          reviewOutcome: "approved",
        }),
      ).toThrow();
    },
  );

  test("rejects an unsupported review outcome", () => {
    expect(() =>
      pullRequestReviewActivitySchema.parse({
        ...createActivityFields(),
        source: "review",
        reviewOutcome: "pending",
      }),
    ).toThrow();
  });
});

const loadedContext = {
  status: "loaded" as const,
  providerId: "github",
  pullRequest: {
    providerId: "github",
    number: 733,
    title: "feat(agent-studio): rework task panel",
    url: "https://github.com/Maxsky5/openducktor/pull/733",
    state: "open" as const,
  },
  aggregateStatus: "pending" as const,
  checks: [
    {
      name: "test",
      workflow: "CI",
      status: "in_progress" as const,
      conclusion: null,
      url: "https://github.com/Maxsky5/openducktor/actions/runs/1",
      details: null,
      startedAt: "2026-07-10T08:00:00Z",
      completedAt: null,
    },
  ],
  comments: [
    {
      id: "comment-1",
      author: "reviewer",
      authorAvatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
      body: "Please adjust this.",
      patch: null,
      suggestionPatches: [],
      suggestionWarning: null,
      url: "https://github.com/Maxsky5/openducktor/pull/733#discussion_r1",
      createdAt: "2026-07-10T08:01:00Z",
      updatedAt: "2026-07-10T08:02:00Z",
      path: "src/index.ts",
      line: 1,
      threadId: "thread-1",
      isResolved: false,
      source: "review_thread" as const,
    },
  ],
  reviewThreads: { openCount: 1 },
  refreshedAt: "2026-07-10T08:03:00Z",
};

describe("pullRequestReviewContextSchema", () => {
  test.each([
    {
      status: "no_pull_request" as const,
      providerId: "github",
      reason: "No pull request is linked.",
    },
    {
      status: "error" as const,
      providerId: "github",
      reason: "GitHub could not be reached.",
    },
    {
      status: "unavailable" as const,
      providerId: "gitlab",
      reason: "GitLab integration is not configured.",
    },
  ])("accepts the $status variant", (context) => {
    expect(pullRequestReviewContextSchema.parse(context)).toEqual(context);
  });

  test("accepts a loaded review context with validated provider data", () => {
    expect(pullRequestReviewContextSchema.parse(loadedContext)).toEqual(loadedContext);
  });

  test.each([
    ["pull request URL", { pullRequest: { ...loadedContext.pullRequest, url: "not a URL" } }],
    ["check URL", { checks: [{ ...loadedContext.checks[0], url: "not a URL" }] }],
    [
      "comment author avatar URL",
      { comments: [{ ...loadedContext.comments[0], authorAvatarUrl: "not a URL" }] },
    ],
    ["comment timestamp", { comments: [{ ...loadedContext.comments[0], createdAt: "yesterday" }] }],
    ["refresh timestamp", { refreshedAt: "soon" }],
  ])("rejects an invalid %s", (_label, invalidField) => {
    expect(() =>
      pullRequestReviewContextSchema.parse({ ...loadedContext, ...invalidField }),
    ).toThrow();
  });
});
