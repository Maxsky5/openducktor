import { tmpdir } from "node:os";
import {
  type CloneRepositoryEntry,
  cloneRepositoryEntrySchema,
  GITLAB_ACCOUNT_REFUSED_REASON,
  type GitlabProblem,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { MACHINE_OUTPUT_ENV } from "../../infrastructure/process/process-environment";
import type { AzureOrganizationConnectionsPort } from "../../ports/azure-organization-connections-port";
import type { CloneRepositoryListPort } from "../../ports/clone-repository-list-port";
import type { SystemCommandPort } from "../../ports/system-command-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { gitlabProblemOf } from "./gitlab/http";
import type { GitlabMemberProjects } from "./gitlab/member-projects";

/** A large account needs many sequential pages. */
const LIST_TIMEOUT_MS = 60_000;

type ListedRepository = {
  name: string;
  url?: string | null | undefined;
  sshUrl?: string | null | undefined;
};

const githubRepositorySchema = z
  .object({ full_name: z.string(), clone_url: z.string(), ssh_url: z.string() })
  .transform((value) => ({ name: value.full_name, url: value.clone_url, sshUrl: value.ssh_url }));

/** Azure DevOps puts the organization in the user part of its HTTPS addresses. */
const withoutCredentials = (value: string): string => {
  const url = new URL(value);
  url.username = "";
  url.password = "";
  return url.href;
};

const toEntry = ({ name, url, sshUrl }: ListedRepository): CloneRepositoryEntry | null => {
  if (!url || !URL.canParse(url)) return null;
  const entry = { name, url: withoutCredentials(url) };
  const withSsh = cloneRepositoryEntrySchema.safeParse({ ...entry, sshUrl });
  if (withSsh.success) return withSsh.data;
  return cloneRepositoryEntrySchema.safeParse(entry).data ?? null;
};

const listError = (message: string, cause?: unknown) =>
  new HostOperationError({ operation: "cloneRepositories.list", message, cause });

const ACCOUNT_PROBLEMS: ReadonlySet<GitlabProblem | undefined> = new Set([
  "access_revoked",
  "missing_scope",
  "sign_in_required",
  "token_expired",
] as const);

/** Tells the client that a retry cannot help, so it offers a new sign-in or token. */
const asRefusedAccount = (error: HostError): HostError =>
  ACCOUNT_PROBLEMS.has(gitlabProblemOf(error)?.problem)
    ? new HostValidationError({
        field: "accountId",
        message: error.message,
        cause: error,
        details: { reason: GITLAB_ACCOUNT_REFUSED_REASON },
      })
    : error;

export const createCloneRepositoryList = ({
  systemCommands,
  toolDiscovery,
  gitlabProjects,
  azureRepositories,
}: {
  systemCommands: SystemCommandPort;
  toolDiscovery: ToolDiscoveryPort;
  gitlabProjects: GitlabMemberProjects;
  azureRepositories: AzureOrganizationConnectionsPort["repositories"];
}): CloneRepositoryListPort => {
  const githubRepositories = Effect.gen(function* () {
    const executable = yield* toolDiscovery.resolveToolPath("githubCli");
    const result = yield* systemCommands
      .runCommandAllowFailure(
        executable,
        [
          "api",
          "--hostname",
          "github.com",
          "--paginate",
          "user/repos?per_page=100",
          "--jq",
          ".[] | {full_name, clone_url, ssh_url}",
        ],
        {
          cwd: tmpdir(),
          env: { ...MACHINE_OUTPUT_ENV, GH_PROMPT_DISABLED: "1" },
          timeoutMs: LIST_TIMEOUT_MS,
        },
      )
      .pipe(
        Effect.mapError((cause) =>
          listError(
            "GitHub CLI did not finish listing the repositories. Check the network connection of the server, then retry.",
            cause,
          ),
        ),
      );
    // The output can hold account data or a token, so the error does not repeat it.
    if (!result.ok)
      return yield* listError(
        "GitHub CLI could not list the repositories. On the server, run `gh auth status`. Sign in with `gh auth login` if needed. Then retry.",
      );
    return yield* Effect.try({
      // The CLI writes one JSON object per line for every page.
      try: () =>
        result.stdout
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => githubRepositorySchema.parse(JSON.parse(line))),
      catch: () =>
        listError(
          "GitHub CLI returned an unknown repository list. Update it on the server, then retry.",
        ),
    });
  });

  const entriesOf = (
    label: string,
    repositories: Effect.Effect<ListedRepository[], HostError>,
  ): Effect.Effect<CloneRepositoryEntry[], HostError> =>
    Effect.gen(function* () {
      const listed = yield* repositories;
      const entries = listed.flatMap((repository) => toEntry(repository) ?? []);
      if (listed.length > 0 && entries.length === 0)
        return yield* listError(
          `${label} returned no repository with an HTTPS address. Paste the SSH address of the repository instead.`,
        );
      return entries;
    });

  return {
    list: (input) => {
      switch (input.provider) {
        case "github":
          return entriesOf("GitHub", githubRepositories);
        case "gitlab":
          return entriesOf(
            "GitLab",
            gitlabProjects(input.accountId).pipe(Effect.mapError(asRefusedAccount)),
          );
        case "azure_devops":
          return entriesOf("Azure DevOps", azureRepositories(input.connectionId));
      }
    },
  };
};
