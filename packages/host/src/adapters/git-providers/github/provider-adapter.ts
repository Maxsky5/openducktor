import {
  GITHUB_PROVIDER_DESCRIPTOR,
  type GitProviderDescriptor,
  type GithubGitProviderRepository,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { GitPort } from "../../../ports/git-port";
import type {
  GitProviderHealthPort,
  GitProviderPort,
  GitProviderRepositoryPort,
  IssueReaderPort,
  PullRequestProviderPort,
} from "../../../ports/git-provider-port";
import type { PullRequestReviewProviderPort } from "../../../ports/pull-request-review-provider-port";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";
import { createGithubCli, type GithubCli } from "./cli";
import { createGithubProviderHealthPort } from "./health";
import { createGithubIssueReader } from "./issues";
import { createGithubPullRequestProviderPort } from "./pull-requests";
import { createGithubPullRequestReviewAdapter } from "./review/adapter";
import { createGithubProviderRepositoryAdapter } from "./repository";
import type { GitProviderWorkspace } from "../../../ports/git-provider-workspace";

export class GithubProviderAdapter implements GitProviderPort {
  private readonly repositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository>;
  private readonly healthPort: GitProviderHealthPort;
  private readonly githubCli: GithubCli;
  private readonly pullRequestReviewPort: PullRequestReviewProviderPort;
  private readonly issueReaderPort: IssueReaderPort;

  constructor({
    gitPort,
    systemCommands,
    toolDiscovery,
  }: {
    gitPort: GitPort;
    systemCommands: SystemCommandPort;
    toolDiscovery: ToolDiscoveryPort;
  }) {
    const githubCli = createGithubCli({ systemCommands, toolDiscovery });
    const repositoryPort = createGithubProviderRepositoryAdapter({
      gitPort,
    });
    const getRepository = (repoConfig: GitProviderWorkspace) =>
      repositoryPort.getRepository(repoConfig);

    this.repositoryPort = repositoryPort;
    this.healthPort = createGithubProviderHealthPort({
      githubCli,
      repositoryPort,
    });
    this.githubCli = githubCli;
    this.pullRequestReviewPort = createGithubPullRequestReviewAdapter({
      githubCli,
      getRepository,
    });
    this.issueReaderPort = createGithubIssueReader({ githubCli, repositoryPort });
  }

  getDescriptor(): GitProviderDescriptor {
    return GITHUB_PROVIDER_DESCRIPTOR;
  }

  repository(): GitProviderRepositoryPort<GithubGitProviderRepository> {
    return this.repositoryPort;
  }

  health(): GitProviderHealthPort {
    return this.healthPort;
  }

  /**
   * Each command gets its own port, which reads the remote mapping of a checkout once. The Git
   * remotes of the checkout are on the runner, so each read is a runner operation.
   */
  pullRequests() {
    return Effect.sync((): PullRequestProviderPort =>
      createGithubPullRequestProviderPort({
        githubCli: this.githubCli,
        repositoryPort: withCommandMapping(this.repositoryPort),
      }),
    );
  }

  pullRequestReview() {
    return Effect.succeed(this.pullRequestReviewPort);
  }

  issues() {
    return Effect.succeed(this.issueReaderPort);
  }
}

/**
 * The repository port of one command. Its first successful mapping read of a checkout serves the
 * later operations of the same command. A failed read is not kept.
 */
const withCommandMapping = (
  repositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository>,
): GitProviderRepositoryPort<GithubGitProviderRepository> => {
  const mappings = new Map<
    string,
    { repository: GithubGitProviderRepository; remoteName: string }
  >();
  return {
    ...repositoryPort,
    getMapping: (repoConfig) =>
      Effect.suspend(() => {
        const key = JSON.stringify([repoConfig.repoPath, repoConfig.git.provider ?? null]);
        const known = mappings.get(key);
        if (known !== undefined) return Effect.succeed(known);
        return repositoryPort
          .getMapping(repoConfig)
          .pipe(Effect.tap((mapping) => Effect.sync(() => mappings.set(key, mapping))));
      }),
  };
};
