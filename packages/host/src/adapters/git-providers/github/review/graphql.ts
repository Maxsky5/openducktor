import type { GithubGitProviderRepository } from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage, HostValidationError } from "../../../../effect/host-errors";
import { runGithubApi, type GithubCli } from "../cli";

export type GithubReviewReadInput = {
  githubCli: GithubCli;
  repoPath: string | null;
  repository: GithubGitProviderRepository;
  pullRequestNumber: number;
};

export type GithubGraphqlVariable = {
  flag: "-f" | "-F";
  name: string;
  value: string | number | boolean;
};

/** Runs a query for one pull request. A failure names `field` as the part that is missing. */
export const runReviewGraphql = (
  input: GithubReviewReadInput,
  query: string,
  variables: readonly GithubGraphqlVariable[],
  field: string,
) =>
  runGithubApi(input.githubCli, input.repoPath, input.repository.host, [
    "graphql",
    "-f",
    `query=${query}`,
    ...variables.flatMap(({ flag, name, value }) => [flag, `${name}=${value}`]),
  ]).pipe(
    Effect.mapError(
      (cause) =>
        new HostValidationError({
          field,
          message: errorMessage(cause),
          cause,
          details: { pullRequestNumber: input.pullRequestNumber },
        }),
    ),
  );
