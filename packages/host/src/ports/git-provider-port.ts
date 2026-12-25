import type {
  GitProviderDescriptor,
  IssueImageGetResult,
  GitProviderHealth,
  GitProviderId,
  GitProviderRepository,
  SourceIssue,
  PullRequest,
  PullRequestSearchQuery,
  PullRequestsSearchResult,
  TaskApprovalContext,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { GitProviderCapabilityError, GitProviderRepositoryError } from "./git-provider-errors";
import type { PullRequestReviewProviderPort } from "./pull-request-review-provider-port";
import type { GitProviderWorkspace } from "./git-provider-workspace";

export type GitProviderRepositoryMapping<
  Repository extends GitProviderRepository = GitProviderRepository,
> = {
  repository: Repository;
  remoteName: string;
};

export type GitProviderRepositoryPort<
  Repository extends GitProviderRepository = GitProviderRepository,
> = {
  detectRepository(
    repoPath: string,
  ): Effect.Effect<Repository, HostError | GitProviderRepositoryError>;
  getRepository(
    repoConfig: GitProviderWorkspace,
  ): Effect.Effect<Repository, HostError | GitProviderRepositoryError>;
  getMapping(
    repoConfig: GitProviderWorkspace,
  ): Effect.Effect<
    GitProviderRepositoryMapping<Repository>,
    HostError | GitProviderRepositoryError
  >;
};

export type GitProviderHealthPort = {
  getStatus(repoConfig: GitProviderWorkspace): Effect.Effect<GitProviderHealth, HostError>;
};

export type PullRequestProviderInput = {
  repoConfig: GitProviderWorkspace;
};

export type ProviderPullRequest = {
  record: PullRequest;
  sourceBranch: string;
  targetBranch: string;
  /**
   * The last commit of the source branch in the pull request. It stays the same after a merge.
   * Absent when the provider does not send it.
   */
  headOid?: string;
};

export type PullRequestBranchInput = PullRequestProviderInput & {
  sourceBranch: string;
};

export type GetPullRequestByNumberInput = PullRequestProviderInput & {
  number: number;
};

export type UpsertPullRequestInput = PullRequestProviderInput & {
  approval: TaskApprovalContext;
  title: string;
  body: string;
};

export type RefreshPullRequestInput = PullRequestProviderInput & {
  linkedPullRequest: PullRequest;
};

type ListedPullRequestInput = {
  linkedPullRequest: PullRequest;
  /** A row of `listOpen`. */
  listed: ProviderPullRequest;
};

type SearchPullRequestsInput = PullRequestProviderInput & {
  query: PullRequestSearchQuery;
};

export type PullRequestProviderPort = {
  providerId: GitProviderId;
  findOpenForSourceBranch(
    input: PullRequestBranchInput,
  ): Effect.Effect<ProviderPullRequest | undefined, HostError | GitProviderRepositoryError>;
  findLatestMergedForSourceBranch(
    input: PullRequestBranchInput,
  ): Effect.Effect<ProviderPullRequest | undefined, HostError | GitProviderRepositoryError>;
  /**
   * Lists every open and draft pull request of the repository, from all pages. It leaves out each
   * pull request whose source branch is not in this repository, such as a fork.
   */
  listOpen(
    input: PullRequestProviderInput,
  ): Effect.Effect<ProviderPullRequest[], HostError | GitProviderRepositoryError>;
  getByNumber(
    input: GetPullRequestByNumberInput,
  ): Effect.Effect<ProviderPullRequest, HostError | GitProviderRepositoryError>;
  refresh(
    input: RefreshPullRequestInput,
  ): Effect.Effect<ProviderPullRequest, HostError | GitProviderRepositoryError>;
  /** Runs the identity checks of `refresh` before a list row replaces the read of a link. */
  requireListedLink(input: ListedPullRequestInput): Effect.Effect<void, HostError>;
  resolvePublishRemote(
    input: PullRequestProviderInput,
  ): Effect.Effect<string, HostError | GitProviderRepositoryError>;
  upsert(
    input: UpsertPullRequestInput,
  ): Effect.Effect<PullRequest, HostError | GitProviderRepositoryError>;
  /**
   * Finds pull requests of the repository, newest first by creation date. Only the provider's
   * own not-found answer for a number gives no items. Each other failure stays an error.
   */
  search(
    input: SearchPullRequestsInput,
  ): Effect.Effect<PullRequestsSearchResult, HostError | GitProviderRepositoryError>;
};

export type IssueReaderPort = {
  providerId: GitProviderId;
  scope(
    repoConfig: GitProviderWorkspace,
  ): Effect.Effect<string, HostError | GitProviderRepositoryError>;
  resolveLegacyScope?(
    repoConfig: GitProviderWorkspace,
    legacyScope: string,
  ): Effect.Effect<string | undefined, HostError | GitProviderRepositoryError>;
  list(input: {
    repoConfig: GitProviderWorkspace;
    scope?: string;
    search: string;
    page: number;
    snapshot?: string;
  }): Effect.Effect<
    {
      items: SourceIssue[];
      nextPage?: number | undefined;
      snapshot?: string;
      incompleteResults?: boolean;
    },
    HostError | GitProviderRepositoryError
  >;
  get(input: {
    repoConfig: GitProviderWorkspace;
    scope?: string;
    sourceId: string;
  }): Effect.Effect<SourceIssue, HostError | GitProviderRepositoryError>;
  prepareGet(
    repoConfig: GitProviderWorkspace,
    scope?: string,
  ): Effect.Effect<
    (sourceId: string) => Effect.Effect<SourceIssue, HostError | GitProviderRepositoryError>,
    HostError | GitProviderRepositoryError
  >;
  readImage?(input: {
    repoConfig: GitProviderWorkspace;
    sourceId: string;
    url: string;
    savedDescription?: string | undefined;
  }): Effect.Effect<IssueImageGetResult, HostError | GitProviderRepositoryError>;
};

export type GitProviderPort = {
  getDescriptor(): GitProviderDescriptor;
  repository(): GitProviderRepositoryPort;
  health(): GitProviderHealthPort;
  pullRequests(): Effect.Effect<PullRequestProviderPort, GitProviderCapabilityError>;
  pullRequestReview(): Effect.Effect<PullRequestReviewProviderPort, GitProviderCapabilityError>;
  issues(): Effect.Effect<IssueReaderPort, GitProviderCapabilityError>;
};
