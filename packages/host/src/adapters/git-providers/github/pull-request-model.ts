import {
  GITHUB_PROVIDER_DESCRIPTOR,
  type PullRequest,
  pullRequestSchema,
} from "@openducktor/contracts";
import { errorMessage, HostValidationError } from "../../../effect/host-errors";
import type { ProviderPullRequest } from "../../../ports/git-provider-port";
import { parseJson } from "../../../effect/json";
import { z, type JSONType } from "zod";

const GITHUB_PROVIDER_ID = GITHUB_PROVIDER_DESCRIPTOR.id;

export const combinedCommandOutput = (stdout: string, stderr: string): string => {
  const trimmedStdout = stdout.trim();
  const trimmedStderr = stderr.trim();
  if (!trimmedStdout) {
    return trimmedStderr;
  }
  if (!trimmedStderr) {
    return trimmedStdout;
  }
  return `${trimmedStdout}\n${trimmedStderr}`;
};

const nonBlankStringSchema = z
  .string()
  .refine((value) => value.length > 0 && value === value.trim(), {
    error: "String must not be blank or padded with whitespace",
  });

const githubPullBranchRefSchema = z.object({
  ref: nonBlankStringSchema,
  sha: nonBlankStringSchema.optional(),
  /** The repository of the branch. A deleted fork has none. */
  repo: z.object({ id: z.number().int() }).nullable().optional(),
});

const githubPullResponseSchema = z.object({
  number: z.number().int().positive(),
  html_url: nonBlankStringSchema,
  state: nonBlankStringSchema,
  draft: z.boolean().optional(),
  created_at: nonBlankStringSchema,
  updated_at: nonBlankStringSchema,
  merged_at: nonBlankStringSchema.nullable().optional(),
  closed_at: nonBlankStringSchema.nullable().optional(),
  head: githubPullBranchRefSchema,
  base: githubPullBranchRefSchema,
});

type GithubPullResponse = z.infer<typeof githubPullResponseSchema>;

const parseGithubPullPayload = (value: JSONType): GithubPullResponse => {
  const parsed = githubPullResponseSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  const field = parsed.error.issues[0]?.path.join(".") || "payload";
  throw new HostValidationError({
    field,
    message: `GitHub pull request response field ${field} is missing or invalid.`,
    cause: parsed.error,
  });
};

/** A merged or closed pull request keeps its end state. Only an open one can be a draft. */
export const githubPullRequestState = ({
  merged,
  open,
  draft,
}: {
  merged: boolean;
  open: boolean;
  draft: boolean;
}): PullRequest["state"] => {
  if (merged) return "merged";
  if (!open) return "closed_unmerged";
  return draft ? "draft" : "open";
};

const normalizeGithubPullRequest = (response: GithubPullResponse): ProviderPullRequest => {
  const mergedAt = response.merged_at ?? undefined;
  const closedAt = response.closed_at ?? undefined;
  const state = githubPullRequestState({
    merged: mergedAt !== undefined,
    open: response.state.toLowerCase() === "open",
    draft: response.draft === true,
  });
  const recordInput: z.input<typeof pullRequestSchema> = {
    providerId: GITHUB_PROVIDER_ID,
    number: response.number,
    url: response.html_url,
    state,
    createdAt: response.created_at,
    updatedAt: response.updated_at,
    lastSyncedAt: new Date().toISOString(),
  };
  if (mergedAt !== undefined) {
    recordInput.mergedAt = mergedAt;
  }
  if (closedAt !== undefined) {
    recordInput.closedAt = closedAt;
  }
  const pullRequest: ProviderPullRequest = {
    record: pullRequestSchema.parse(recordInput),
    sourceBranch: response.head.ref,
    targetBranch: response.base.ref,
  };
  if (response.head.sha !== undefined) pullRequest.headOid = response.head.sha;
  return pullRequest;
};

export const parseGithubPullListResponse = (payload: string): ProviderPullRequest[] =>
  parseGithubPullList(payload).map(normalizeGithubPullRequest);

/**
 * The fields of one pull request that OpenDucktor reads. A full row has two repositories and the
 * body, and a sync reads every open row of the repository.
 */
export const GITHUB_PULL_LIST_FILTER =
  ".[] | {number, html_url, state, draft, created_at, updated_at, merged_at, closed_at, head: {ref: .head.ref, sha: .head.sha, repo: (.head.repo | if . then {id} else null end)}, base: {ref: .base.ref, repo: {id: .base.repo.id}}}";

/**
 * Reads the rows of `GITHUB_PULL_LIST_FILTER`, one JSON object for each line. Keeps the pull
 * requests whose source branch is in the base repository: no forks.
 */
export const parseGithubSameRepositoryPullRows = (rows: string): ProviderPullRequest[] =>
  rows
    .split("\n")
    .filter((row) => row.trim() !== "")
    .map((row) => parseGithubPullPayload(parseGithubJson(row, "list")))
    .filter(({ head, base }) => head.repo != null && head.repo.id === base.repo?.id)
    .map(normalizeGithubPullRequest);

/** Parses one GitHub response. */
const parseGithubJson = (payload: string, kind: "list" | "detail"): JSONType => {
  try {
    return parseJson(payload);
  } catch (cause) {
    throw new HostValidationError({
      field: "payload",
      message: `Failed to parse GitHub pull request ${kind === "list" ? "list " : ""}response: ${errorMessage(cause)}`,
      cause,
    });
  }
};

const parseGithubPullList = (payload: string): GithubPullResponse[] => {
  const parsed = parseGithubJson(payload, "list");
  const responses = Array.isArray(parsed) ? parsed : undefined;
  if (!responses) {
    throw new HostValidationError({
      field: "payload",
      message: "Failed to parse GitHub pull request list response: expected an array.",
    });
  }
  const flattened = responses.every((entry) => Array.isArray(entry)) ? responses.flat() : responses;
  return flattened.map(parseGithubPullPayload);
};

export const parseGithubPullResponse = (payload: string): ProviderPullRequest => {
  return normalizeGithubPullRequest(parseGithubPullPayload(parseGithubJson(payload, "detail")));
};

export const isEditablePullRequest = (pullRequest: PullRequest | undefined): boolean =>
  pullRequest?.providerId === GITHUB_PROVIDER_ID &&
  (pullRequest.state === "open" || pullRequest.state === "draft");
