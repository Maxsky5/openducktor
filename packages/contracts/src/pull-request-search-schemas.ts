import { z } from "zod";
import { gitPullRequestStateSchema } from "./git-schemas";
import { pullRequestReferenceSchema } from "./pull-request-reference";
import { workspaceProviderScopeSchema } from "./workspace-id-schemas";

/** The most rows that one pull request search returns. */
export const PULL_REQUEST_SEARCH_LIMIT = 20;

/** The largest pull request number. GitHub GraphQL reads numbers as 32-bit integers. */
export const PULL_REQUEST_NUMBER_MAX = 2_147_483_647;

/**
 * An empty query lists the newest pull requests, digits find one number, other text searches
 * titles. In a task session, the pull request linked to `taskId` comes first in the newest ones.
 */
export const pullRequestSearchQuerySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("recent"), taskId: z.string().trim().min(1).optional() }),
  z.strictObject({
    kind: z.literal("number"),
    number: z.number().int().positive().max(PULL_REQUEST_NUMBER_MAX),
  }),
  z.strictObject({ kind: z.literal("title"), text: z.string().trim().min(1) }),
]);
export type PullRequestSearchQuery = z.infer<typeof pullRequestSearchQuerySchema>;

export const pullRequestsSearchInputSchema = z.strictObject({
  ...workspaceProviderScopeSchema.shape,
  query: pullRequestSearchQuerySchema,
});
export type PullRequestsSearchInput = z.infer<typeof pullRequestsSearchInputSchema>;

export const pullRequestSearchItemSchema = pullRequestReferenceSchema.extend({
  state: gitPullRequestStateSchema,
});
export type PullRequestSearchItem = z.infer<typeof pullRequestSearchItemSchema>;

export const pullRequestsSearchResultSchema = z.strictObject({
  items: z.array(pullRequestSearchItemSchema).max(PULL_REQUEST_SEARCH_LIMIT),
  /** True when a title search covered only the newest pull requests of the repository. */
  recentOnly: z.boolean(),
});
export type PullRequestsSearchResult = z.infer<typeof pullRequestsSearchResultSchema>;
