import { describe, expect, test } from "bun:test";
import {
  type CloneRepositoryListInput,
  GITLAB_ACCOUNT_REFUSED_REASON,
  type GitlabAccount,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { SystemCommandRunResult } from "../../ports/system-command-port";
import { createCloneRepositoryList } from "./clone-repository-list";
import { createGitlabConnectionAdapter } from "./gitlab/connection";
import { createGitlabHttp } from "./gitlab/http";
import { createGitlabMemberProjects } from "./gitlab/member-projects";
import { createGitlabRestClient } from "./gitlab/rest-client";

const unexpected = () => Effect.die(new Error("Unexpected call"));

/** A source that a test does not set fails the test when a search uses it. */
const setup = ({
  github,
  gitlabProjects = unexpected,
  azureRepositories = unexpected,
}: Partial<
  Pick<Parameters<typeof createCloneRepositoryList>[0], "gitlabProjects" | "azureRepositories">
> & { github?: Partial<SystemCommandRunResult> | HostOperationError }) => {
  const calls: { command: string; args: string[] }[] = [];
  const repositories = createCloneRepositoryList({
    toolDiscovery: {
      discoverTool: unexpected,
      resolveTool: unexpected,
      resolveToolPath: (toolId) => (github ? Effect.succeed(`/tools/${toolId}`) : unexpected()),
      validateToolPath: unexpected,
    },
    gitlabProjects,
    azureRepositories,
    systemCommands: {
      resolveCommandPath: unexpected,
      versionCommand: unexpected,
      runCommandAllowFailure: (command, args) => {
        calls.push({ command, args });
        return github instanceof HostOperationError
          ? Effect.fail(github)
          : Effect.succeed({ ok: true, stdout: "", stderr: "", ...github });
      },
    },
  });
  return {
    calls,
    list: (input: CloneRepositoryListInput) => Effect.runPromise(repositories.list(input)),
    fail: (input: CloneRepositoryListInput) =>
      Effect.runPromise(Effect.flip(repositories.list(input))),
  };
};

const ACCOUNT_ID = "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11";

/** The real GitLab connection and REST client. Only the network, account rows, and secrets are fake. */
const setupGitlab = (
  respond: (request: Request) => Response,
  account: Partial<GitlabAccount> | null = {},
) => {
  const requests: Request[] = [];
  const http = createGitlabHttp(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return respond(request);
  });
  const connection = createGitlabConnectionAdapter({
    http,
    accounts: {
      list: unexpected,
      get: (accountId) =>
        Effect.succeed(
          account && {
            accountId,
            instanceUrl: "https://gitlab.com",
            userId: 7,
            username: "alice",
            displayName: "Alice",
            authKind: "token",
            tokenExpiresAt: null,
            ...account,
          },
        ),
      findByUser: unexpected,
      upsert: unexpected,
      delete: unexpected,
      listUnreferenced: unexpected,
      listKnownInstances: unexpected,
    },
    secrets: {
      read: () => Effect.succeed({ kind: "token", token: "secret-token" }),
      save: unexpected,
      delete: unexpected,
      snapshot: unexpected,
      restore: unexpected,
    },
    clientId: "client",
  });
  const { list, fail } = setup({
    gitlabProjects: createGitlabMemberProjects({
      client: createGitlabRestClient({ http, connection }),
      connection,
    }),
  });
  const input = { provider: "gitlab", accountId: ACCOUNT_ID } as const;
  return { requests, list: () => list(input), fail: () => fail(input) };
};

const gitlabProject = (host: string, path: string) => ({
  path_with_namespace: path,
  http_url_to_repo: `https://${host}/${path}.git`,
  ssh_url_to_repo: `git@${host}:${path}.git`,
});

describe("createCloneRepositoryList", () => {
  test("lists every page of the GitHub account, with organization repositories", async () => {
    const line = (owner: string) =>
      JSON.stringify({
        full_name: `${owner}/app`,
        clone_url: `https://github.com/${owner}/app.git`,
        ssh_url: `git@github.com:${owner}/app.git`,
      });
    const { calls, list } = setup({
      github: { stdout: `${line("me")}\n${line("org")}\n` },
    });

    expect(await list({ provider: "github" })).toEqual(
      ["me", "org"].map((owner) => ({
        name: `${owner}/app`,
        url: `https://github.com/${owner}/app.git`,
        sshUrl: `git@github.com:${owner}/app.git`,
      })),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("/tools/githubCli");
    expect(calls[0]?.args.slice(0, 5)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--paginate",
      "user/repos?per_page=100",
    ]);
  });

  test("lists Azure DevOps repositories without the user name in their addresses", async () => {
    const path = "Desktop%20App/_git/app";
    const { list } = setup({
      azureRepositories: (connectionId) =>
        Effect.succeed([
          {
            name: connectionId,
            url: `https://contoso@dev.azure.com/contoso/${path}`,
            sshUrl: "git@ssh.dev.azure.com:v3/contoso/Desktop%20App/app",
          },
        ]),
    });
    expect(await list({ provider: "azure_devops", connectionId: ACCOUNT_ID })).toEqual([
      {
        name: ACCOUNT_ID,
        url: `https://dev.azure.com/contoso/${path}`,
        sshUrl: "git@ssh.dev.azure.com:v3/contoso/Desktop%20App/app",
      },
    ]);
  });

  test.each([
    [{ ok: false, stdout: "secret-body", stderr: "secret-token" }, "gh auth login"],
    [{ stdout: "secret-body" }, "unknown repository list"],
  ])("explains a failed GitHub search without its output: %o", async (github, message) => {
    const error = await setup({ github }).fail({ provider: "github" });
    expect(error.message).toContain(message);
    expect(JSON.stringify(error)).not.toContain("secret");
  });
});

test("reports a GitHub search that did not finish with its cause", async () => {
  const github = new HostOperationError({ operation: "run", message: "Timed out" });
  const error = await setup({ github }).fail({ provider: "github" });
  expect(error).toMatchObject({ operation: "cloneRepositories.list", cause: github });
});

describe("GitLab repositories", () => {
  test("lists every member project of the account on an instance with a sub-path", async () => {
    const instanceUrl = "https://code.corp/gitlab";
    const host = "code.corp/gitlab";
    const { list, requests } = setupGitlab(
      (request) =>
        new URL(request.url).searchParams.get("page") === "1"
          ? Response.json([gitlabProject(host, "group/sub/app")], {
              headers: { "x-next-page": "2" },
            })
          : Response.json([gitlabProject(host, "alice/tool")], { headers: { "x-next-page": "" } }),
      { instanceUrl },
    );

    expect((await list()).map(({ name, url }) => ({ name, url }))).toEqual([
      { name: "group/sub/app", url: `https://${host}/group/sub/app.git` },
      { name: "alice/tool", url: `https://${host}/alice/tool.git` },
    ]);
    expect(requests.map(({ url }) => url)).toEqual(
      [1, 2].map(
        (page) =>
          `${instanceUrl}/api/v4/projects?membership=true&simple=true&page=${page}&per_page=100`,
      ),
    );
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer secret-token",
      "Bearer secret-token",
    ]);
  });

  test("returns only names and addresses without credentials", async () => {
    const { list } = setupGitlab(() =>
      Response.json([
        {
          id: 1,
          description: "Internal",
          path_with_namespace: "group/app",
          http_url_to_repo: "https://user:pass@gitlab.com/group/app.git",
          ssh_url_to_repo: "git@gitlab.com:group/app.git",
        },
        {
          path_with_namespace: "group/no-ssh",
          http_url_to_repo: "https://gitlab.com/group/no-ssh.git",
          ssh_url_to_repo: null,
        },
      ]),
    );
    expect(await list()).toEqual([
      {
        name: "group/app",
        url: "https://gitlab.com/group/app.git",
        sshUrl: "git@gitlab.com:group/app.git",
      },
      { name: "group/no-ssh", url: "https://gitlab.com/group/no-ssh.git" },
    ]);
  });

  test("asks for an SSH address when no project has an HTTPS address", async () => {
    const { fail } = setupGitlab(() =>
      Response.json([{ ...gitlabProject("gitlab.com", "group/app"), http_url_to_repo: null }]),
    );
    expect((await fail()).message).toContain("Paste the SSH address");
  });

  test.each([
    ["an unknown account", null, "account_missing"],
    ["an HTTP instance", { instanceUrl: "http://code.corp" }, "http_consent_required"],
  ])("refuses %s without a network request", async (_name, account, problem) => {
    const { fail, requests } = setupGitlab(() => Response.json([]), account);
    expect(await fail()).toMatchObject({ details: { problem } });
    expect(requests).toEqual([]);
  });

  test.each([
    // Only a new token or sign-in of the account fixes this one.
    [401, { reason: GITLAB_ACCOUNT_REFUSED_REASON }],
    [403, { problem: "project_unreachable" }],
    [429, { problem: "rate_limited" }],
    [500, { problem: "gitlab_error" }],
  ])("fails the whole list when a later page answers HTTP %i", async (status, details) => {
    const { fail } = setupGitlab((request) =>
      new URL(request.url).searchParams.get("page") === "1"
        ? Response.json([gitlabProject("gitlab.com", "group/app")], {
            headers: { "x-next-page": "2" },
          })
        : Response.json({ message: "Refused" }, { status }),
    );
    const error = await fail();
    expect(error).toMatchObject({ details });
    expect(JSON.stringify(error)).not.toContain("secret-token");
  });
});
