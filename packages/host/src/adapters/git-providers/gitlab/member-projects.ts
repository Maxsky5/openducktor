import { Effect } from "effect";
import { z } from "zod";
import type { HostError } from "../../../effect/host-errors";
import type { GitlabConnectionPort } from "../../../ports/gitlab-connection-port";
import type { GitlabRestClient } from "./rest-client";

// An instance can turn off one clone protocol, so either address can be missing.
const memberProjectSchema = z
  .object({
    path_with_namespace: z.string().min(1),
    http_url_to_repo: z.string().nullish(),
    ssh_url_to_repo: z.string().nullish(),
  })
  .transform((project) => ({
    name: project.path_with_namespace,
    url: project.http_url_to_repo,
    sshUrl: project.ssh_url_to_repo,
  }));

export type GitlabMemberProjects = (
  accountId: string,
) => Effect.Effect<z.output<typeof memberProjectSchema>[], HostError>;

/** Reads every project that the account is a member of, on the instance of the account. */
export const createGitlabMemberProjects =
  ({
    client,
    connection,
  }: {
    client: Pick<GitlabRestClient, "pages">;
    connection: Pick<GitlabConnectionPort, "accountAuthorization">;
  }): GitlabMemberProjects =>
  (accountId) =>
    connection.accountAuthorization(accountId).pipe(
      Effect.flatMap((authorization) =>
        client.pages(
          authorization,
          {
            operation: "list projects",
            path: "/projects",
            query: { membership: true, simple: true },
          },
          memberProjectSchema,
        ),
      ),
    );
