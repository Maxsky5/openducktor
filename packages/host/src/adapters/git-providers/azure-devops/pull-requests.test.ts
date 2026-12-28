/* oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- Bun's mock wrapper does not preserve the fetch function metadata. */
import { describe, expect, mock, test } from "bun:test";
import type {
  AzureDevOpsRepository,
  PullRequest,
  RepoConfig,
  TaskApprovalContext,
} from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { GitProviderRepositoryPort } from "../../../ports/git-provider-port";
import { createAzureDevOpsPullRequestPort } from "./pull-requests";
import { azureDevOpsResolvedRepositoryIdentity } from "@openducktor/core";
import { createAzureDevOpsRestClient } from "./rest-client";

const repository: AzureDevOpsRepository = {
  providerId: "azure_devops",
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization: "OpenDucktor",
  project: "Desktop",
  name: "app",
};

const repoConfig: RepoConfig & { repoPath: string } = {
  workspaceId: "workspace-1",
  workspaceName: "OpenDucktor",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  repoPath: "/repo",
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: { provider: { id: "azure_devops", enabled: true, autoDetected: false, repository } },
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
};

const approval: TaskApprovalContext = {
  taskId: "task-42",
  taskStatus: "human_review",
  workingDirectory: "/worktrees/repo/task-42",
  sourceBranch: "odt/task-42",
  targetBranch: { remote: "origin", branch: "main" },
  defaultMergeMethod: "merge_commit",
  hasUncommittedChanges: false,
  uncommittedFileCount: 0,
};

const resolvedRepository = {
  id: "repository-1",
  name: "app",
  project: { id: "project-1", name: "Desktop" },
};

const pullRequestResponse = (number: number) => ({
  pullRequestId: number,
  status: "completed",
  isDraft: false,
  sourceRefName: "refs/heads/odt/task-42",
  targetRefName: "refs/heads/main",
  creationDate: new Date(Date.UTC(2026, 0, 1, 0, 0, number)).toISOString(),
  closedDate: new Date(Date.UTC(2026, 0, 2, 0, 0, number)).toISOString(),
  repository: resolvedRepository,
});

const connection: AzureDevOpsConnectionPort = {
  shutdown: () => Effect.void,
  getAuthorization: () => Effect.succeed({ headerValue: "Bearer secret", account: null }),
  getState: () => Effect.die(new Error("unexpected connection state")),
  replacePat: () => Effect.die(new Error("unexpected PAT replacement")),
  startCloudSignIn: () => Effect.die(new Error("unexpected sign-in")),
  cancelCloudSignIn: () => Effect.die(new Error("unexpected sign-in cancellation")),
  disconnect: () => Effect.die(new Error("unexpected disconnect")),
  removeWorkspaceCredentials: () => Effect.die(new Error("unexpected workspace cleanup")),
  removeUnusedCredentials: () => Effect.die(new Error("unexpected workspace cleanup")),
};

const repositoryPort: GitProviderRepositoryPort<AzureDevOpsRepository> = {
  detectRepository: () => Effect.die(new Error("unexpected detection")),
  getRepository: () => Effect.succeed(repository),
  getMapping: () => Effect.succeed({ repository, remoteName: "origin" }),
};

describe("Azure DevOps pull request adapter", () => {
  test("lists the active pull requests and leaves out pull requests from forks", async () => {
    const requests: string[] = [];
    const active = (number: number) => ({ ...pullRequestResponse(number), status: "active" });
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        const url = String(input);
        requests.push(url);
        if (!url.includes("/pullrequests")) return new Response(JSON.stringify(resolvedRepository));
        return new Response(
          JSON.stringify({
            value: [
              active(1),
              { ...active(2), forkSource: { repository: { id: "fork-1" } } },
              active(3),
            ],
          }),
        );
      }) as unknown as typeof fetch,
    });
    const port = createAzureDevOpsPullRequestPort({ client, repositoryPort });

    const open = await Effect.runPromise(port.listOpen({ repoConfig }));

    expect(open.map(({ record }) => [record.number, record.state])).toEqual([
      [1, "open"],
      [3, "open"],
    ]);
    const list = new URL(requests.find((url) => url.includes("/pullrequests"))!);
    expect(list.searchParams.get("searchCriteria.status")).toBe("active");
    expect(list.searchParams.has("searchCriteria.sourceRefName")).toBe(false);
  });

  test("rejects a legacy link before it sends an Azure DevOps request", async () => {
    const requests: string[] = [];
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response(JSON.stringify(resolvedRepository));
      }) as unknown as typeof fetch,
    });
    const port = createAzureDevOpsPullRequestPort({ client, repositoryPort });
    const linkedPullRequest: PullRequest = {
      providerId: "azure_devops",
      number: 42,
      url: "https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/42",
      state: "open",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const failure = await Effect.runPromise(
      port.refresh({ repoConfig, linkedPullRequest }).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({ field: "pullRequest.repositoryIdentity" });
    expect(requests).toEqual([]);
  });

  test("does not read a same-number pull request from another repository", async () => {
    const requests: string[] = [];
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response(JSON.stringify(resolvedRepository));
      }) as unknown as typeof fetch,
    });
    const port = createAzureDevOpsPullRequestPort({ client, repositoryPort });
    const linkedPullRequest: PullRequest = {
      providerId: "azure_devops",
      repositoryIdentity: azureDevOpsResolvedRepositoryIdentity({
        ...repository,
        projectId: "project-1",
        repositoryId: "repository-2",
      }),
      number: 42,
      url: "https://dev.azure.com/OpenDucktor/Desktop/_git/other/pullrequest/42",
      state: "open",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const failure = await Effect.runPromise(
      port.refresh({ repoConfig, linkedPullRequest }).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({ field: "pullRequest.repositoryIdentity" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain("pullrequests/42");
  });

  test("rejects an update when the linked pull request uses another source branch", async () => {
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/pullrequests/42")) {
          return new Response(
            JSON.stringify({
              ...pullRequestResponse(42),
              status: "active",
              closedDate: undefined,
              sourceRefName: "refs/heads/odt/other-task",
            }),
          );
        }
        return new Response(JSON.stringify(resolvedRepository));
      }) as unknown as typeof fetch,
    });
    const port = createAzureDevOpsPullRequestPort({ client, repositoryPort });
    const linkedApproval = {
      ...approval,
      pullRequest: {
        providerId: "azure_devops",
        repositoryIdentity: azureDevOpsResolvedRepositoryIdentity({
          ...repository,
          projectId: "project-1",
          repositoryId: "repository-1",
        }),
        number: 42,
        url: "https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/42",
        state: "open" as const,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };

    const failure = await Effect.runPromise(
      port
        .upsert({ repoConfig, approval: linkedApproval, title: "Task 42", body: "Body" })
        .pipe(Effect.flip),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({ field: "sourceBranch" });
  });

  test("reads all offset pages when it finds the latest merged pull request", async () => {
    const urls: string[] = [];
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        urls.push(url.toString());
        if (!url.pathname.endsWith("/pullrequests")) {
          return new Response(JSON.stringify(resolvedRepository));
        }
        const offset = Number(url.searchParams.get("$skip") ?? "0");
        const values =
          offset === 0
            ? Array.from({ length: 100 }, (_value, index) => pullRequestResponse(index + 1))
            : [pullRequestResponse(101)];
        return new Response(JSON.stringify({ value: values }));
      }) as unknown as typeof fetch,
    });
    const port = createAzureDevOpsPullRequestPort({ client, repositoryPort });

    const result = await Effect.runPromise(
      port.findLatestMergedForSourceBranch({ repoConfig, sourceBranch: "odt/task-42" }),
    );

    expect(result?.record.number).toBe(101);
    const pages = urls.filter((url) => new URL(url).pathname.endsWith("/pullrequests"));
    expect(pages).toHaveLength(2);
    expect(new URL(pages[1]!).searchParams.get("$skip")).toBe("100");
  });
});

describe("Azure DevOps pull request search", () => {
  const searchResponse = (
    number: number,
    overrides: { title?: string; status?: string; isDraft?: boolean } = {},
  ) => ({
    ...pullRequestResponse(number),
    title: `Pull request ${number}`,
    ...overrides,
  });

  const searchPort = (answer: (url: URL) => Response | undefined) => {
    const urls: URL[] = [];
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        urls.push(url);
        return answer(url) ?? new Response(JSON.stringify(resolvedRepository));
      }) as unknown as typeof fetch,
    });
    return { port: createAzureDevOpsPullRequestPort({ client, repositoryPort }), urls };
  };

  const listUrls = (urls: readonly URL[]) =>
    urls.filter((url) => url.pathname.endsWith("/pullrequests"));

  test("lists the newest pull requests of every status with their web address", async () => {
    const { port, urls } = searchPort((url) =>
      url.pathname.endsWith("/pullrequests")
        ? new Response(
            JSON.stringify({
              value: [
                searchResponse(1, { status: "abandoned" }),
                searchResponse(3, { status: "active", isDraft: true }),
                searchResponse(2),
              ],
            }),
          )
        : undefined,
    );

    const result = await Effect.runPromise(port.search({ repoConfig, query: { kind: "recent" } }));

    expect(result).toEqual({
      items: [
        {
          number: 3,
          title: "Pull request 3",
          url: "https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/3",
          state: "draft",
        },
        {
          number: 2,
          title: "Pull request 2",
          url: "https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/2",
          state: "merged",
        },
        {
          number: 1,
          title: "Pull request 1",
          url: "https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/1",
          state: "closed_unmerged",
        },
      ],
      recentOnly: false,
    });
    const [list] = listUrls(urls);
    expect(list?.searchParams.get("searchCriteria.status")).toBe("all");
    expect(list?.searchParams.get("$top")).toBe("20");
  });

  test("finds one pull request by its ID", async () => {
    const { port, urls } = searchPort((url) =>
      url.pathname.endsWith("/pullrequests/42")
        ? new Response(JSON.stringify(searchResponse(42)))
        : undefined,
    );

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 42 } }),
    );

    expect(result.items.map((item) => item.number)).toEqual([42]);
    expect(urls.some((url) => url.pathname.endsWith("/pullrequests/42"))).toBe(true);
  });

  test("returns no match only for the pull request not-found error", async () => {
    const { port } = searchPort((url) =>
      url.pathname.endsWith("/pullrequests/99")
        ? new Response(
            JSON.stringify({
              message: "TF401180: The requested pull request was not found.",
              typeKey: "GitPullRequestNotFoundException",
            }),
            { status: 404 },
          )
        : undefined,
    );

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 99 } }),
    );

    expect(result).toEqual({ items: [], recentOnly: false });
  });

  test.each([
    {
      name: "a missing repository",
      status: 404,
      body: JSON.stringify({
        message: "TF401019: The Git repository does not exist.",
        typeKey: "GitRepositoryNotFoundException",
      }),
      message: "TF401019",
    },
    { name: "a rejected credential", status: 401, body: "", message: "Sign in again" },
  ])("reports $name during a number search", async ({ status, body, message }) => {
    const { port } = searchPort((url) =>
      url.pathname.endsWith("/pullrequests/99") ? new Response(body, { status }) : undefined,
    );

    const failure = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 99 } }).pipe(Effect.flip),
    );

    expect(failure.message).toContain(message);
  });

  /** A repository with `total` pull requests that answers each page as Azure DevOps does. */
  const repositoryOf = (total: number) =>
    searchPort((url) => {
      if (!url.pathname.endsWith("/pullrequests")) return undefined;
      const skip = Number(url.searchParams.get("$skip") ?? "0");
      const top = Number(url.searchParams.get("$top"));
      const value = Array.from({ length: Math.max(0, Math.min(top, total - skip)) }, (_, index) =>
        searchResponse(skip + index + 1, {
          title: (skip + index) % 2 === 0 ? `Fix LOGIN ${skip + index + 1}` : "Other",
        }),
      );
      return new Response(JSON.stringify({ value }));
    });

  test("filters titles of the newest 200 pull requests without case", async () => {
    const { port, urls } = repositoryOf(250);

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "login" } }),
    );

    expect(result.recentOnly).toBe(true);
    expect(result.items).toHaveLength(20);
    expect(result.items[0]).toMatchObject({ number: 199, title: "Fix LOGIN 199" });
    expect(result.items.every((item) => item.title.startsWith("Fix LOGIN"))).toBe(true);
    expect(
      listUrls(urls).map((url) => [url.searchParams.get("$skip"), url.searchParams.get("$top")]),
    ).toEqual([
      ["0", "100"],
      ["100", "101"],
    ]);
  });

  test("searches every pull request of a repository with exactly 200", async () => {
    const { port } = repositoryOf(200);

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "login" } }),
    );

    expect(result.recentOnly).toBe(false);
    expect(result.items[0]).toMatchObject({ number: 199 });
  });

  test("reads one page and searches every pull request when the first page is short", async () => {
    const { port, urls } = searchPort((url) =>
      url.pathname.endsWith("/pullrequests")
        ? new Response(
            JSON.stringify({
              value: [searchResponse(1, { title: "Login page" }), searchResponse(2)],
            }),
          )
        : undefined,
    );

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "LOGIN" } }),
    );

    expect(result).toMatchObject({ items: [{ number: 1 }], recentOnly: false });
    expect(listUrls(urls)).toHaveLength(1);
  });
});
