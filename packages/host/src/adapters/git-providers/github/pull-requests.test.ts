import { describe, expect, test } from "bun:test";
import {
  type GithubGitProviderRepository,
  type PullRequest,
  type TaskApprovalContext,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { GitProviderRepositoryPort } from "../../../ports/git-provider-port";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";
import { createGithubCli, type GithubCli } from "./cli";
import { parseGithubPullListResponse, parseGithubPullResponse } from "./pull-request-model";
import { createGithubPullRequestProviderPort } from "./pull-requests";
import { providerWorkspaceFixture } from "../provider-workspace.test-support";

const githubPullResponse = {
  number: 42,
  html_url: "https://github.com/openducktor/openducktor/pull/42",
  state: "open",
  draft: false,
  created_at: "2026-05-01T10:00:00Z",
  updated_at: "2026-05-02T10:00:00Z",
  merged_at: null,
  closed_at: null,
  head: { ref: "odt/task-42" },
  base: { ref: "main" },
};

const githubCliForPayload = (
  payload: string,
  calls: string[][] = [],
  timeouts: (number | undefined)[] = [],
) =>
  createGithubCli({
    systemCommands: {
      resolveCommandPath: (command) => Effect.succeed(command),
      versionCommand: () => Effect.succeed("gh version 2.95.0"),
      runCommandAllowFailure: (_command, args, options) =>
        Effect.sync(() => {
          calls.push(args);
          timeouts.push(options?.timeoutMs);
          return { ok: true, stdout: payload, stderr: "", exitCode: 0 };
        }),
    },
    toolDiscovery: {
      discoverTool: () => Effect.die("unexpected discoverTool call"),
      resolveTool: () => Effect.die("unexpected resolveTool call"),
      resolveToolPath: () => Effect.succeed("gh"),
      validateToolPath: () => Effect.die("unexpected validateToolPath call"),
    },
  });

const repoConfig = providerWorkspaceFixture({
  git: {
    provider: {
      id: "github",
      enabled: true,
      repository: { host: "github.com", owner: "openai", name: "openducktor" },
    },
  },
});

const repositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository> = {
  detectRepository: () => Effect.die(new Error("unexpected repository detection")),
  getRepository: () => Effect.succeed({ host: "github.com", owner: "openai", name: "openducktor" }),
  getMapping: () =>
    Effect.succeed({
      repository: { host: "github.com", owner: "openai", name: "openducktor" },
      remoteName: "publish",
    }),
};

const mappedRepositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository> = {
  ...repositoryPort,
  getRepository: () => Effect.die("Expected Pull Request operation to check repository mapping"),
};

const approvalContext = (pullRequest?: PullRequest): TaskApprovalContext => {
  const context: TaskApprovalContext = {
    taskId: "task-42",
    taskStatus: "human_review",
    workingDirectory: "/worktrees/repo/task-42",
    sourceBranch: "odt/task-42",
    targetBranch: { branch: "main" },
    defaultMergeMethod: "merge_commit",
    hasUncommittedChanges: false,
    uncommittedFileCount: 0,
  };
  if (pullRequest !== undefined) {
    context.pullRequest = pullRequest;
  }
  return context;
};

describe("GitHub pull request response parsing", () => {
  test("parses the exact gh response fields used by task state", () => {
    expect(parseGithubPullResponse(JSON.stringify(githubPullResponse))).toMatchObject({
      record: {
        number: 42,
        state: "open",
        url: "https://github.com/openducktor/openducktor/pull/42",
      },
      sourceBranch: "odt/task-42",
      targetBranch: "main",
    });
  });

  test("flattens paginated gh arrays after validating every pull request", () => {
    expect(parseGithubPullListResponse(JSON.stringify([[githubPullResponse]]))).toHaveLength(1);
  });

  test("rejects a response whose known branch contract is malformed", () => {
    const malformed = { ...githubPullResponse, head: { ref: 42 } };
    expect(() => parseGithubPullResponse(JSON.stringify(malformed))).toThrow(
      "GitHub pull request response field head.ref is missing or invalid.",
    );
  });

  test("rejects padded external identifiers instead of rewriting them", () => {
    const padded = { ...githubPullResponse, head: { ref: "odt/task-42 " } };
    expect(() => parseGithubPullResponse(JSON.stringify(padded))).toThrow(
      "GitHub pull request response field head.ref is missing or invalid.",
    );
  });
});

describe("GitHub Pull Request capability failures", () => {
  test("preserves the field on malformed GitHub payloads", async () => {
    const malformed = { ...githubPullResponse, head: { ref: 42 } };

    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify([malformed])),
      repositoryPort,
    });

    const failure = await Effect.runPromise(
      port.findOpenForSourceBranch({ repoConfig, sourceBranch: "odt/task-42" }).pipe(Effect.flip),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({ field: "head.ref" });
  });

  test("preserves the field when a pull request read returns malformed data", async () => {
    const malformed = { ...githubPullResponse, head: { ref: 42 } };

    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify(malformed)),
      repositoryPort,
    });

    const failure = await Effect.runPromise(
      port.getByNumber({ repoConfig, number: 42 }).pipe(Effect.flip),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({ field: "head.ref" });
  });

  test("disables inherited CLI color so gh api stdout remains parseable JSON", async () => {
    const commandCalls: Array<{
      args: string[];
      options: Parameters<SystemCommandPort["runCommandAllowFailure"]>[2];
    }> = [];
    const systemCommands: SystemCommandPort = {
      resolveCommandPath(command) {
        return Effect.succeed(command);
      },
      versionCommand() {
        return Effect.succeed("gh version 2.95.0");
      },
      runCommandAllowFailure(_command, args, options) {
        commandCalls.push({ args, options });
        const machineJson =
          options?.env?.NO_COLOR === "1" &&
          options.env.FORCE_COLOR === "0" &&
          options.env.CLICOLOR_FORCE === "0";
        return Effect.succeed({
          ok: true,
          stdout: machineJson ? "[]" : "\u001b[1;37m[\u001b[m\u001b[1;37m]\u001b[m\n",
          stderr: "",
        });
      },
    };
    const toolDiscovery: ToolDiscoveryPort = {
      discoverTool: () => Effect.die("Unexpected discoverTool call"),
      resolveTool: () => Effect.die("Unexpected resolveTool call"),
      resolveToolPath: () => Effect.succeed("gh"),
      validateToolPath: () => Effect.die("Unexpected validateToolPath call"),
    };
    const githubCli = createGithubCli({ systemCommands, toolDiscovery });

    const port = createGithubPullRequestProviderPort({ githubCli, repositoryPort });

    const pullRequest = await Effect.runPromise(
      port.findOpenForSourceBranch({ repoConfig, sourceBranch: "odt/task-1" }),
    );

    expect(pullRequest).toBeUndefined();
    expect(commandCalls[0]?.options?.env).toMatchObject({
      GH_PROMPT_DISABLED: "1",
      NO_COLOR: "1",
      CLICOLOR: "0",
      CLICOLOR_FORCE: "0",
      FORCE_COLOR: "0",
    });
  });
});

describe("createGithubPullRequestProviderPort", () => {
  test("finds the latest merged pull request for a source branch", async () => {
    const older = {
      ...githubPullResponse,
      number: 41,
      state: "closed",
      merged_at: "2026-05-02T09:00:00Z",
      updated_at: "2026-05-02T11:00:00Z",
    };
    const latest = {
      ...githubPullResponse,
      number: 42,
      state: "closed",
      merged_at: "2026-05-02T10:00:00Z",
      updated_at: "2026-05-02T10:00:00Z",
    };
    const calls: string[][] = [];
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify([[latest, older]]), calls),
      repositoryPort: mappedRepositoryPort,
    });

    const pullRequest = await Effect.runPromise(
      port.findLatestMergedForSourceBranch({ repoConfig, sourceBranch: "odt/task-42" }),
    );

    expect(pullRequest?.record.number).toBe(42);
    expect(pullRequest?.record.state).toBe("merged");
    expect(calls[0]).toEqual(expect.arrayContaining(["--paginate", "--slurp"]));
  });

  test.each([
    [{ state: "open", draft: true }, "draft"],
    [{ state: "closed", draft: true }, "closed_unmerged"],
    [{ state: "closed", draft: true, merged_at: "2026-05-03T10:00:00Z" }, "merged"],
    [{ state: "open", draft: false }, "open"],
  ] as const)("maps a pull request with %p to %s", (fields, state) => {
    expect(
      parseGithubPullResponse(JSON.stringify({ ...githubPullResponse, ...fields })).record.state,
    ).toBe(state);
  });

  test("checks repository mapping before reading a pull request by number", async () => {
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify(githubPullResponse)),
      repositoryPort: mappedRepositoryPort,
    });

    const pullRequest = await Effect.runPromise(port.getByNumber({ repoConfig, number: 42 }));

    expect(pullRequest.record.number).toBe(42);
  });

  test("resolves the matching remote used to publish the task branch", async () => {
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload("[]"),
      repositoryPort,
    });

    await expect(Effect.runPromise(port.resolvePublishRemote({ repoConfig }))).resolves.toBe(
      "publish",
    );
  });

  test("rejects refresh for a linked pull request from another provider", async () => {
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify(githubPullResponse)),
      repositoryPort,
    });

    const failure = await Effect.runPromise(
      port
        .refresh({
          repoConfig,
          linkedPullRequest: {
            providerId: "gitlab",
            number: 42,
            url: "https://gitlab.example.com/openai/openducktor/-/merge_requests/42",
            state: "open",
            createdAt: "2026-05-01T10:00:00Z",
            updatedAt: "2026-05-02T10:00:00Z",
          },
        })
        .pipe(Effect.flip),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({
      field: "pullRequest.providerId",
      details: {
        linkedProviderId: "gitlab",
        configuredProviderId: "github",
      },
    });
  });

  test("creates a pull request with provider-private GitHub arguments", async () => {
    const calls: string[][] = [];
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify(githubPullResponse), calls),
      repositoryPort: mappedRepositoryPort,
    });

    const pullRequest = await Effect.runPromise(
      port.upsert({
        repoConfig,
        approval: approvalContext(),
        title: "  Task 42  ",
        body: "Task body",
      }),
    );

    expect(pullRequest.number).toBe(42);
    expect(calls[0]).toEqual(
      expect.arrayContaining([
        "--method",
        "POST",
        "head=odt/task-42",
        "base=main",
        "title=Task 42",
        "body=Task body",
      ]),
    );
  });

  test("updates an existing editable pull request", async () => {
    const calls: string[][] = [];
    const port = createGithubPullRequestProviderPort({
      githubCli: githubCliForPayload(JSON.stringify(githubPullResponse), calls),
      repositoryPort: mappedRepositoryPort,
    });

    await Effect.runPromise(
      port.upsert({
        repoConfig,
        approval: approvalContext({
          providerId: "github",
          number: 42,
          url: githubPullResponse.html_url,
          state: "draft",
          createdAt: githubPullResponse.created_at,
          updatedAt: githubPullResponse.updated_at,
        }),
        title: "Task 42",
        body: "Updated body",
      }),
    );

    expect(calls[0]).toEqual(
      expect.arrayContaining([
        "--method",
        "PATCH",
        "repos/openai/openducktor/pulls/42",
        "title=Task 42",
        "body=Updated body",
      ]),
    );
    expect(calls[0]).not.toContain("head=odt/task-42");
    expect(calls[0]).not.toContain("base=main");
  });
});

describe("GitHub pull request search", () => {
  const node = (number: number, state: "OPEN" | "CLOSED" | "MERGED", isDraft = false) => ({
    number,
    title: `Pull request ${number}`,
    url: `https://github.com/openai/openducktor/pull/${number}`,
    state,
    isDraft,
  });

  const searchPort = (result: { ok: boolean; stdout: string; stderr?: string }) => {
    const calls: string[][] = [];
    const githubCli: GithubCli = {
      resolve: () =>
        Effect.succeed({
          executablePath: "gh",
          getAuth: () => Effect.die("unexpected auth request"),
          readVersion: () => Effect.die("unexpected version request"),
          run: (args) =>
            Effect.sync(() => {
              calls.push(args);
              return {
                ok: result.ok,
                stdout: result.stdout,
                stderr: result.stderr ?? "",
              };
            }),
        }),
    };
    return { port: createGithubPullRequestProviderPort({ githubCli, repositoryPort }), calls };
  };

  test("lists the newest pull requests and maps each state", async () => {
    const { port, calls } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              nodes: [
                node(4, "OPEN", true),
                node(3, "MERGED", true),
                node(2, "CLOSED"),
                node(1, "OPEN"),
              ],
            },
          },
        },
      }),
    });

    const result = await Effect.runPromise(port.search({ repoConfig, query: { kind: "recent" } }));

    expect(result.recentOnly).toBe(false);
    expect(result.items.map(({ number, state }) => ({ number, state }))).toEqual([
      { number: 4, state: "draft" },
      { number: 3, state: "merged" },
      { number: 2, state: "closed_unmerged" },
      { number: 1, state: "open" },
    ]);
    expect(result.items[0]).toEqual({
      number: 4,
      title: "Pull request 4",
      url: "https://github.com/openai/openducktor/pull/4",
      state: "draft",
    });
    const query = calls[0]?.find((arg) => arg.startsWith("query="));
    expect(query).toContain(
      "pullRequests(first: 20, orderBy: {field: CREATED_AT, direction: DESC})",
    );
    expect(calls[0]).toEqual(
      expect.arrayContaining(["--hostname", "github.com", "owner=openai", "name=openducktor"]),
    );
  });

  test("searches every title of a repository with exactly 100 pull requests", async () => {
    const { port } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              nodes: Array.from({ length: 100 }, (_, index) => node(100 - index, "OPEN")),
              pageInfo: { hasNextPage: false },
            },
          },
          search: { nodes: [] },
        },
      }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "request 9" } }),
    );

    expect(result.recentOnly).toBe(false);
  });

  test("shows a closed draft as closed", async () => {
    const { port } = searchPort({
      ok: true,
      stdout: JSON.stringify({ data: { repository: { pullRequest: node(42, "CLOSED", true) } } }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 42 } }),
    );

    expect(result.items[0]?.state).toBe("closed_unmerged");
  });

  test("names the invalid field of a row, as the other providers do", async () => {
    const { port } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: { repository: { pullRequest: { ...node(42, "OPEN"), url: "ftp://example.com/42" } } },
      }),
    });

    const failure = await Effect.runPromise(
      Effect.flip(port.search({ repoConfig, query: { kind: "number", number: 42 } })),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.url",
      message: "GitHub returned a pull request with an invalid url. Retry the search.",
    });
  });

  test("finds one pull request by number", async () => {
    const { port, calls } = searchPort({
      ok: true,
      stdout: JSON.stringify({ data: { repository: { pullRequest: node(42, "OPEN") } } }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 42 } }),
    );

    expect(result.items.map((item) => item.number)).toEqual([42]);
    expect(calls[0]).toEqual(expect.arrayContaining(["-F", "number=42"]));
  });

  test("searches titles with the text quoted in the search query", async () => {
    const { port, calls } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false } } },
          search: { nodes: [node(7, "OPEN")] },
        },
      }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: 'Fix "login" bug' } }),
    );

    expect(result).toEqual({
      items: [{ number: 7, title: "Pull request 7", url: node(7, "OPEN").url, state: "open" }],
      recentOnly: false,
    });
    expect(calls[0]).toContain(
      'search=repo:openai/openducktor is:pr in:title "Fix \\"login\\" bug" sort:created-desc',
    );
    const query = calls[0]?.find((arg) => arg.startsWith("query="));
    expect(query).toContain("search(type: ISSUE, first: 20, query: $search)");
    expect(query).toContain(
      "pullRequests(first: 100, orderBy: {field: CREATED_AT, direction: DESC})",
    );
  });

  test("finds parts of words in the newest titles, without letter case", async () => {
    const titled = (number: number, title: string) => ({ ...node(number, "OPEN"), title });
    const { port } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              nodes: [titled(30, "Default to expiring LOGIN tokens"), titled(29, "Fix the docs")],
              pageInfo: { hasNextPage: false },
            },
          },
          search: { nodes: [titled(12, "Ogive chart")] },
        },
      }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "ogi" } }),
    );

    expect(result.items.map((item) => item.number)).toEqual([30, 12]);
    expect(result.recentOnly).toBe(false);
  });

  test("tells that parts of words cover only the newest titles of a large repository", async () => {
    const { port } = searchPort({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              nodes: Array.from({ length: 100 }, (_, index) => node(200 - index, "OPEN")),
              pageInfo: { hasNextPage: true },
            },
          },
          search: { nodes: [] },
        },
      }),
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "title", text: "request 19" } }),
    );

    expect(result.recentOnly).toBe(true);
    expect(result.items.map((item) => item.number)).toEqual([
      199, 198, 197, 196, 195, 194, 193, 192, 191, 190,
    ]);
  });

  test("returns no match when GitHub does not find the pull request number", async () => {
    const { port } = searchPort({
      ok: false,
      stdout: JSON.stringify({
        data: { repository: { pullRequest: null } },
        errors: [
          {
            type: "NOT_FOUND",
            path: ["repository", "pullRequest"],
            message: "Could not resolve to a PullRequest with the number of 99.",
          },
        ],
      }),
      stderr: "gh: Could not resolve to a PullRequest with the number of 99.",
    });

    const result = await Effect.runPromise(
      port.search({ repoConfig, query: { kind: "number", number: 99 } }),
    );

    expect(result).toEqual({ items: [], recentOnly: false });
  });

  test.each([
    {
      name: "a missing repository",
      result: {
        ok: false,
        stdout: JSON.stringify({
          data: { repository: null },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository"],
              message: "Could not resolve to a Repository with the name 'openai/openducktor'.",
            },
          ],
        }),
      },
      message: "Could not resolve to a Repository",
    },
    {
      name: "a rate limit",
      result: {
        ok: false,
        stdout: JSON.stringify({
          data: null,
          errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user." }],
        }),
      },
      message: "API rate limit exceeded",
    },
    {
      name: "an HTTP error",
      result: {
        ok: false,
        stdout: JSON.stringify({
          message: "You have exceeded a secondary rate limit.",
          documentation_url: "https://docs.github.com/rest",
        }),
        stderr: "gh: You have exceeded a secondary rate limit. (HTTP 403)",
      },
      message: "You have exceeded a secondary rate limit.",
    },
    {
      name: "a CLI failure",
      result: { ok: false, stdout: "", stderr: "gh: authentication required" },
      message: "authentication required",
    },
  ])("reports $name during a number search", async ({ result, message }) => {
    const { port } = searchPort(result);

    await expect(
      Effect.runPromise(port.search({ repoConfig, query: { kind: "number", number: 99 } })),
    ).rejects.toThrow(message);
  });

  test("reads the last commit of the source branch", () => {
    const merged = { ...githubPullResponse, head: { ref: "odt/task-42", sha: "abc123" } };

    expect(parseGithubPullResponse(JSON.stringify(merged)).headOid).toBe("abc123");
    expect("headOid" in parseGithubPullResponse(JSON.stringify(githubPullResponse))).toBe(false);
  });

  describe("GitHub open pull request list", () => {
    test("gives the run that reads all pages more time than a run of one request", async () => {
      const timeouts: (number | undefined)[] = [];
      const port = createGithubPullRequestProviderPort({
        githubCli: githubCliForPayload("", [], timeouts),
        repositoryPort,
      });

      expect(await Effect.runPromise(port.listOpen({ repoConfig }))).toEqual([]);
      expect(timeouts).toEqual([60_000]);
    });

    test("reads every page and leaves out pull requests from forks", async () => {
      const calls: string[][] = [];
      const sameRepository = { id: 1 };
      const page = [
        {
          ...githubPullResponse,
          head: { ref: "odt/a", repo: sameRepository },
          base: { ref: "main", repo: sameRepository },
        },
        {
          ...githubPullResponse,
          number: 43,
          head: { ref: "odt/a", repo: { id: 2 } },
          base: { ref: "main", repo: sameRepository },
        },
        {
          ...githubPullResponse,
          number: 44,
          head: { ref: "odt/a", repo: null },
          base: { ref: "main", repo: sameRepository },
        },
      ];
      const port = createGithubPullRequestProviderPort({
        githubCli: githubCliForPayload(
          // `gh` prints one row for each line, with an empty line at the end.
          `${page.map((row) => JSON.stringify(row)).join("\n")}\n`,
          calls,
        ),
        repositoryPort,
      });

      const pullRequests = await Effect.runPromise(port.listOpen({ repoConfig }));

      expect(pullRequests.map(({ record, sourceBranch }) => [record.number, sourceBranch])).toEqual(
        [[42, "odt/a"]],
      );
      expect(calls.at(-1)).toEqual(
        expect.arrayContaining([
          "--paginate",
          "repos/openai/openducktor/pulls",
          "state=open",
          "--jq",
        ]),
      );
    });
  });
});
