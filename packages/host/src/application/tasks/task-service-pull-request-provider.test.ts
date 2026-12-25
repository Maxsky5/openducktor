import {
  pullRequestProviderTestDouble,
  runTaskPullRequestSync,
} from "../../test-support/pull-request-sync-test-doubles";
import {
  createExistingPathsFilesystemTestDouble,
  createWorkspaceSettingsServiceTestDouble,
} from "../../test-support/service-test-doubles";
import { requireShared } from "../workspaces/shared-repo-settings-reads";
import { SHARED_SETTING_NAMES } from "@openducktor/contracts";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { BUILTIN_TASK_ASSIGNMENT } from "./task-workflows";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { describe, expect, mock, test } from "bun:test";
import type { GitProviderDescriptor, PullRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import { and, eq } from "drizzle-orm";
import {
  applyHostSharedConfigEdits,
  readHostSharedConfig,
} from "../../adapters/sqlite/sqlite-host-settings-store";
import { tasks } from "../../adapters/sqlite/sqlite-host-database-schema";
import { createSqliteTaskStoreHarness } from "../../adapters/sqlite/sqlite-task-store-test-support";
import { HostOperationError } from "../../effect/host-errors";
import { GitProviderCapabilityError } from "../../ports/git-provider-errors";
import type {
  GitProviderPort,
  PullRequestProviderPort,
  ProviderPullRequest,
} from "../../ports/git-provider-port";
import type { PullRequestReviewProviderPort } from "../../ports/pull-request-review-provider-port";
import { createGitProviderResolver } from "../git/git-provider-resolver";
import {
  createBuildSettingsConfig,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  createTaskService,
  extendGitPort,
  type TaskStorePort,
  task,
} from "./test-support/task-workflow-harness";

test.each(["not_configured", "disabled"] as const)(
  "reports a provider skip when it is %s",
  async (reason) => {
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([]));
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver,
      taskStore: {},
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
        git:
          reason === "disabled"
            ? {
                provider: {
                  id: "github",
                  enabled: false,
                  repository: { host: "github.com", owner: "openai", name: "openducktor" },
                  autoDetected: false,
                },
              }
            : {},
      }),
    });
    expect(
      await Effect.runPromise(service.repoPullRequestSync({ workspaceId: "repo" })),
    ).toMatchObject({
      ok: false,
      reason,
      message: expect.stringContaining("Git provider settings"),
    });
  },
);

const linkedPullRequest = (providerId: string): PullRequest => ({
  providerId,
  number: 42,
  url: `https://example.com/${providerId}/pull/42`,
  state: "open",
  createdAt: "2026-05-01T10:00:00Z",
  updatedAt: "2026-05-02T10:00:00Z",
});

const resolvedPullRequest = (providerId: string): ProviderPullRequest => ({
  record: linkedPullRequest(providerId),
  sourceBranch: "odt/task-42",
  targetBranch: "main",
});

const mergedPullRequest = (providerId: string): PullRequest => ({
  ...linkedPullRequest(providerId),
  state: "merged",
  mergedAt: "2026-05-02T10:00:00Z",
});

const resolvedMergedPullRequest = (providerId: string): ProviderPullRequest => ({
  record: mergedPullRequest(providerId),
  sourceBranch: "odt/task-42",
  targetBranch: "main",
});

const unexpected = <Success>(): Effect.Effect<Success, never> =>
  Effect.die(new Error("unexpected provider operation"));

const createPullRequestPort = (
  providerId: string,
  overrides: Partial<PullRequestProviderPort> = {},
) => pullRequestProviderTestDouble({ providerId, ...overrides });

const createProvider = (
  providerDescriptor: GitProviderDescriptor,
  pullRequests: PullRequestProviderPort,
): GitProviderPort => {
  const reviewPort: PullRequestReviewProviderPort = {
    providerId: providerDescriptor.id,
    readContext: () => unexpected(),
  };
  return {
    getDescriptor: () => providerDescriptor,
    repository: () => ({
      detectRepository: () => unexpected(),
      getRepository: () => unexpected(),
      getMapping: () => unexpected(),
    }),
    health: () => ({ getStatus: () => unexpected() }),
    pullRequests: () => Effect.succeed(pullRequests),
    pullRequestReview: () =>
      providerDescriptor.capabilities.supportsPullRequestReview
        ? Effect.succeed(reviewPort)
        : Effect.fail(
            new GitProviderCapabilityError({
              providerId: providerDescriptor.id,
              capability: "pull_request_review",
              message: "Pull Request review is not supported.",
            }),
          ),
    issues: () =>
      Effect.fail(
        new GitProviderCapabilityError({
          providerId: providerDescriptor.id,
          capability: "issues",
          message: "Issue import is not supported.",
        }),
      ),
  };
};

const giteaDescriptor: GitProviderDescriptor = {
  id: "gitea",
  label: "Gitea",
  description: "Test Git provider",
  capabilities: {
    supportsPullRequests: true,
    supportsPullRequestReview: false,
  },
};

const workspaceSettingsService = createBuildWorkspaceSettingsService({
  workspaceId: "repo",
  repoPath: "/repo",
  hooks: { beforeWorktreeRemoval: [] },
  git: {
    provider: {
      id: "gitea",
      enabled: true,
      repository: { host: "gitea.example.com", owner: "openai", name: "openducktor" },
      autoDetected: false,
    },
  },
});

const createClosedLinkService = (persistedProviderId: string) => {
  const provider = createProvider(giteaDescriptor, createPullRequestPort("gitea"));
  const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
  const setPullRequest = mock(() => Effect.succeed(true));
  const transitionTask = mock(() => Effect.succeed(task({ status: "closed" })));
  const service = createTaskService({
    taskWorkflows: builtinTaskWorkflows,
    gitProviderResolver,
    taskStore: {
      listTasks: () => Effect.succeed([task({ status: "closed" })]),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          pullRequest: mergedPullRequest(persistedProviderId),
          agentSessions: [],
        }),
      setPullRequest,
      transitionTask,
    },
    workspaceSettingsService,
  });
  return { service, setPullRequest, transitionTask };
};

describe("createTaskService Pull Request provider ports", () => {
  test("syncs the selected workspace when repository paths and task IDs are identical", async () => {
    const harness = await createSqliteTaskStoreHarness({
      workspaceId: "abcdefghij-one",
      repoPath: "/repo",
    });
    try {
      // The saved config of a checkout without a trusted file is its effective config.
      const template = await Effect.runPromise(
        workspaceSettingsService
          .readRepoSettings("repo")
          .pipe(Effect.flatMap((read) => requireShared(read, SHARED_SETTING_NAMES))),
      );
      const first = { ...template, workspaceId: harness.workspaceId };
      const second = { ...template, workspaceId: "abcdefghij-two" };
      await Effect.runPromise(
        harness.withHostDatabase("test.workspaces", (session) =>
          session.transaction("test.workspaces", (transaction) =>
            Effect.gen(function* () {
              const current = yield* readHostSharedConfig(transaction);
              yield* applyHostSharedConfigEdits(transaction, current, {
                ...current,
                workspaces: { [first.workspaceId]: first, [second.workspaceId]: second },
              });
            }),
          ),
        ),
      );
      const created = await Effect.runPromise(
        harness.store.createTask({
          workspaceId: first.workspaceId,
          status: "human_review",
          workflow: BUILTIN_TASK_ASSIGNMENT,
          task: { title: "First", issueType: "task", priority: 2 },
        }),
      );
      await Effect.runPromise(
        harness.withHostDatabase("test.sameTaskId", (session) =>
          session.transaction("test.sameTaskId", (transaction) =>
            Effect.gen(function* () {
              const [row] = yield* transaction.execute(
                (db) =>
                  db
                    .select()
                    .from(tasks)
                    .where(and(eq(tasks.workspaceId, first.workspaceId), eq(tasks.id, created.id))),
                "test.firstTask",
              );
              if (!row) return yield* Effect.die(new Error("Missing fixture task."));
              yield* transaction.execute(
                (db) =>
                  db.insert(tasks).values({
                    ...row,
                    workspaceId: second.workspaceId,
                    title: "Second",
                  }),
                "test.secondTask",
              );
            }),
          ),
        ),
      );
      for (const workspace of [first, second])
        await Effect.runPromise(
          harness.store.setPullRequest({
            workspaceId: workspace.workspaceId,
            taskId: created.id,
            pullRequest: linkedPullRequest("gitea"),
          }),
        );
      const refreshedWorkspaces: string[] = [];
      const provider = createProvider(
        giteaDescriptor,
        createPullRequestPort("gitea", {
          refresh: ({ repoConfig, linkedPullRequest: linked }) =>
            Effect.sync(() => {
              refreshedWorkspaces.push(repoConfig.workspaceId);
              return {
                record: { ...linked, state: "closed_unmerged", updatedAt: "2026-05-03T10:00:00Z" },
                sourceBranch: "odt/task",
                targetBranch: "main",
              };
            }),
        }),
      );
      const service = createTaskService({
        atomicTaskStore: harness.store,
        // No task has a worktree, so the sync links no pull request.
        taskMergeGit: {
          readWorkspace: () =>
            Effect.succeed({ gitRepoPath: "/repo", taskWorktrees: [], branchTips: [], claims: [] }),
        },
        gitProviderResolver: Effect.runSync(createGitProviderResolver([provider])),
        workspaceSettingsService: createWorkspaceSettingsServiceTestDouble(
          savedRepoSettingsReads((workspaceId) =>
            workspaceId === first.workspaceId ? first : second,
          ),
        ),
      });
      await Effect.runPromise(runTaskPullRequestSync(service, first));
      expect(
        (await Effect.runPromise(harness.store.getTaskMetadata({ ...second, taskId: created.id })))
          .pullRequest?.state,
      ).toBe("open");
      await Effect.runPromise(runTaskPullRequestSync(service, second));
      expect(
        (await Effect.runPromise(harness.store.getTaskMetadata({ ...first, taskId: created.id })))
          .pullRequest?.state,
      ).toBe("closed_unmerged");
      expect(refreshedWorkspaces).toEqual([first.workspaceId, second.workspaceId]);
    } finally {
      await harness.cleanup();
    }
  });

  test("detects an open Pull Request through the configured provider port", async () => {
    const findOpenForSourceBranch = mock(() => Effect.succeed(resolvedPullRequest("gitea")));
    const pullRequests = createPullRequestPort("gitea", { findOpenForSourceBranch });
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const setPullRequest = mock(() => Effect.succeed(true));
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
      setPullRequest,
    };
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitPort: createDirectMergeGitPort({
        calls: [],
        currentBranches: {
          "/worktrees/repo/task-1": { name: "odt/task-42", detached: false },
        },
      }),
      gitProviderResolver,
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      workspaceSettingsService,
    });

    const result = await Effect.runPromise(
      service.detectPullRequest({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(result).toEqual({
      outcome: "linked",
      pullRequest: linkedPullRequest("gitea"),
    });
    expect(findOpenForSourceBranch).toHaveBeenCalledWith({
      repoConfig: expect.objectContaining({ repoPath: "/repo" }),
      sourceBranch: "odt/task-42",
    });
  });

  test("rejects a detected merged Pull Request from another provider", async () => {
    const findLatestMergedForSourceBranch = mock(() =>
      Effect.succeed(resolvedMergedPullRequest("github")),
    );
    const pullRequests = createPullRequestPort("gitea", {
      findOpenForSourceBranch: () => Effect.succeed(undefined),
      findLatestMergedForSourceBranch,
    });
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const setPullRequest = mock(() => Effect.succeed(true));
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitPort: createDirectMergeGitPort({
        calls: [],
        currentBranches: {
          "/worktrees/repo/task-1": { name: "odt/task-42", detached: false },
        },
      }),
      gitProviderResolver,
      taskStore: {
        getTask: () => Effect.succeed(task({ status: "human_review" })),
        getTaskMetadata: () =>
          Effect.succeed({
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            agentSessions: [],
          }),
        setPullRequest,
      },
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      workspaceSettingsService,
    });

    const failure = await Effect.runPromise(
      service.detectPullRequest({ workspaceId: "repo", taskId: "task-1" }).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.providerId",
    });
    expect(findLatestMergedForSourceBranch).toHaveBeenCalledTimes(1);
    expect(setPullRequest).not.toHaveBeenCalled();
  });

  test("links a Pull Request through the configured provider port", async () => {
    const getByNumber = mock(() => Effect.succeed(resolvedPullRequest("gitea")));
    const pullRequests = createPullRequestPort("gitea", { getByNumber });
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const setPullRequest = mock(() => Effect.succeed(true));
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
      setPullRequest,
    };
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver,
      taskStore,
      workspaceSettingsService,
    });

    const result = await Effect.runPromise(
      service.linkPullRequest({
        workspaceId: "repo",
        taskId: "task-1",
        number: 42,
      }),
    );

    expect(result).toEqual(linkedPullRequest("gitea"));
    expect(getByNumber).toHaveBeenCalledWith({
      repoConfig: expect.objectContaining({ repoPath: "/repo" }),
      number: 42,
    });
    expect(setPullRequest).toHaveBeenCalledWith({
      workspaceId: "repo",
      taskId: "task-1",
      pullRequest: linkedPullRequest("gitea"),
    });
  });

  test("rejects a Pull Request returned with a foreign provider identity", async () => {
    const getByNumber = mock(() => Effect.succeed(resolvedPullRequest("github")));
    const pullRequests = createPullRequestPort("gitea", { getByNumber });
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const setPullRequest = mock(() => Effect.succeed(true));
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver,
      taskStore: {
        getTask: () => Effect.succeed(task({ status: "human_review" })),
        getTaskMetadata: () =>
          Effect.succeed({
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            agentSessions: [],
          }),
        setPullRequest,
      },
      workspaceSettingsService,
    });

    const failure = await Effect.runPromise(
      service
        .linkPullRequest({ workspaceId: "repo", taskId: "task-1", number: 42 })
        .pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.providerId",
    });
    expect(setPullRequest).not.toHaveBeenCalled();
  });

  test("rejects a linked Pull Request from a provider other than the configured provider", async () => {
    const refresh = mock(() => Effect.succeed(resolvedPullRequest("github")));
    const pullRequests = createPullRequestPort("gitea", { refresh });
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates: () =>
        Effect.succeed([
          {
            ...task({ status: "human_review" }),
            pullRequest: linkedPullRequest("github"),
          },
        ]),
    };
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver,
      taskStore,
      workspaceSettingsService,
    });

    const failure = await Effect.runPromise(
      runTaskPullRequestSync(service, { workspaceId: "repo" }).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.providerId",
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  test.each(["Task 42", undefined])(
    "uses the provider port to upsert with squash message %s",
    async (message) => {
      const calls: unknown[] = [];
      const resolvePublishRemote = mock(() => Effect.succeed("publish"));
      const upsert = mock((input: Parameters<PullRequestProviderPort["upsert"]>[0]) => {
        expect(Object.hasOwn(input.approval, "pullRequest")).toBe(true);
        expect(input.approval.pullRequest).toBeUndefined();
        expect(Object.hasOwn(input.approval, "suggestedSquashCommitMessage")).toBe(true);
        expect(input.approval.suggestedSquashCommitMessage).toBe(message);
        return Effect.succeed(linkedPullRequest("gitea"));
      });
      const pullRequests = createPullRequestPort("gitea", {
        resolvePublishRemote,
        upsert,
      });
      const provider = createProvider(giteaDescriptor, pullRequests);
      const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
      const taskStore: TaskStorePort = {
        getTask: () => Effect.succeed(task({ status: "human_review" })),
        getTaskMetadata: () =>
          Effect.succeed({
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            agentSessions: [],
          }),
        setPullRequest: () => Effect.succeed(true),
      };
      const gitPort = extendGitPort(
        createDirectMergeGitPort({
          calls,
          currentBranches: {
            "/worktrees/repo/task-1": { name: "odt/task-42", detached: false },
          },
        }),
        {
          getWorktreeStatusSummaryData: () =>
            Effect.succeed({
              currentBranch: { name: "odt/task-42", detached: false },
              fileStatuses: [],
              fileStatusCounts: { total: 0, staged: 0, unstaged: 0 },
              targetAheadBehind: { ahead: 1, behind: 0 },
              upstreamAheadBehind: { outcome: "untracked", ahead: 1 },
            }),
          suggestedSquashCommitMessage: () => Effect.succeed(message),
          pushBranch: (workingDirectory, branch, options) =>
            Effect.sync(() => {
              calls.push({ type: "pushBranch", workingDirectory, branch, options });
              return { outcome: "pushed", remote: "publish", branch, output: "pushed" };
            }),
        },
      );
      const service = createTaskService({
        taskWorkflows: builtinTaskWorkflows,
        gitPort,
        gitProviderResolver,
        settingsConfig: createBuildSettingsConfig(),
        filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
        taskStore,
        taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        workspaceSettingsService,
      });

      await Effect.runPromise(
        service.upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Task 42", body: "Task body" },
        }),
      );

      expect(resolvePublishRemote).toHaveBeenCalledWith({
        repoConfig: expect.objectContaining({ repoPath: "/repo" }),
      });
      expect(calls).toContainEqual({
        type: "pushBranch",
        workingDirectory: "/worktrees/repo/task-1",
        branch: "odt/task-42",
        options: { remote: "publish", setUpstream: true, forceWithLease: false },
      });
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          repoConfig: expect.objectContaining({ repoPath: "/repo" }),
          title: "Task 42",
          body: "Task body",
        }),
      );
    },
  );

  test("rejects linking a merged Pull Request from another provider", async () => {
    const pullRequests = createPullRequestPort("gitea");
    const provider = createProvider(giteaDescriptor, pullRequests);
    const gitProviderResolver = Effect.runSync(createGitProviderResolver([provider]));
    const taskStore: TaskStorePort = {
      listTasks: () => Effect.succeed([task({ status: "human_review" })]),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
    };
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitPort: createDirectMergeGitPort({ calls: [] }),
      gitProviderResolver,
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      workspaceSettingsService,
    });

    const failure = await Effect.runPromise(
      service
        .linkMergedPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: true,
          pullRequest: mergedPullRequest("github"),
        })
        .pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.providerId",
    });
  });

  test("returns a closed task unchanged when the persisted Pull Request matches the provider", async () => {
    const { service, setPullRequest, transitionTask } = createClosedLinkService("gitea");

    const result = await Effect.runPromise(
      service.linkMergedPullRequest({
        workspaceId: "repo",
        taskId: "task-1",
        removeWorktree: true,
        pullRequest: mergedPullRequest("gitea"),
      }),
    );

    expect(result).toMatchObject({ id: "task-1", status: "closed" });
    expect(setPullRequest).not.toHaveBeenCalled();
    expect(transitionTask).not.toHaveBeenCalled();
  });

  test("rejects a closed idempotent link when the persisted Pull Request has provider drift", async () => {
    const { service, setPullRequest, transitionTask } = createClosedLinkService("github");

    const failure = await Effect.runPromise(
      service
        .linkMergedPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: true,
          pullRequest: mergedPullRequest("github"),
        })
        .pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "pullRequest.providerId",
    });
    expect(setPullRequest).not.toHaveBeenCalled();
    expect(transitionTask).not.toHaveBeenCalled();
  });
});

describe("automatic task pull request links", () => {
  const openPullRequest = (number: number, sourceBranch: string) => ({
    record: {
      ...linkedPullRequest("gitea"),
      number,
      url: `https://gitea.example.com/pr/${number}`,
    },
    sourceBranch,
    targetBranch: "main",
  });
  const tip = (branch: string, worktreePath: string | null) => ({
    ref: `refs/heads/${branch}`,
    oid: "a",
    treeOid: "b",
    worktreePath,
  });

  test("links each task to the one open pull request of its worktree branch, without a status change", async () => {
    const listOpen = mock(() =>
      Effect.succeed([
        openPullRequest(1, "odt/linked"),
        openPullRequest(2, "odt/closed"),
        openPullRequest(3, "main"),
        openPullRequest(4, "odt/ambiguous"),
        openPullRequest(5, "odt/ambiguous"),
      ]),
    );
    const provider = createProvider(giteaDescriptor, createPullRequestPort("gitea", { listOpen }));
    const setPullRequest = mock((_input: { taskId: string; pullRequest: PullRequest | null }) =>
      Effect.succeed(true),
    );
    const readWorkspace = mock(() =>
      Effect.succeed({
        gitRepoPath: "/repo",
        taskWorktrees: [
          { taskId: "linked", worktreePath: "/w/linked" },
          // The runner joins this path with `\\`, and Git prints it with `/`.
          { taskId: "closed", worktreePath: "C:\\w\\closed" },
          { taskId: "on-target", worktreePath: "/w/on-target" },
          { taskId: "ambiguous", worktreePath: "/w/ambiguous" },
          { taskId: "detached", worktreePath: "/w/detached" },
        ],
        branchTips: [
          tip("odt/linked", "/w/linked"),
          tip("odt/closed", "C:/w/closed"),
          tip("main", "/w/on-target"),
          tip("odt/ambiguous", "/w/ambiguous"),
          tip("odt/unused", null),
        ],
        claims: [],
      }),
    );
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver: Effect.runSync(createGitProviderResolver([provider])),
      taskMergeGit: { readWorkspace },
      taskStore: {
        listPullRequestSyncCandidates: () => Effect.succeed([]),
        listPullRequestLinkCandidates: () =>
          Effect.succeed([
            { id: "linked", targetBranch: null },
            { id: "closed", targetBranch: null },
            { id: "on-target", targetBranch: null },
            { id: "ambiguous", targetBranch: null },
            { id: "detached", targetBranch: null },
          ]),
        setPullRequest,
      },
      workspaceSettingsService,
    });

    const result = await Effect.runPromise(
      runTaskPullRequestSync(service, { workspaceId: "repo" }),
    );

    expect(result.changedTaskIds).toEqual(["linked", "closed"]);
    expect(
      setPullRequest.mock.calls.map(([input]) => [input.taskId, input.pullRequest?.number]),
    ).toEqual([
      ["linked", 1],
      ["closed", 2],
    ]);
    expect(listOpen).toHaveBeenCalledTimes(1);
    // The write step reads the worktrees again, because they can change after the match.
    expect(readWorkspace).toHaveBeenCalledTimes(2);
  });

  test("reads no Git state and no list without a candidate", async () => {
    const listOpen = mock(() => Effect.succeed([]));
    const provider = createProvider(giteaDescriptor, createPullRequestPort("gitea", { listOpen }));
    const readWorkspace = mock(() => Effect.die("unexpected Git read"));
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver: Effect.runSync(createGitProviderResolver([provider])),
      taskMergeGit: { readWorkspace },
      taskStore: {
        listPullRequestSyncCandidates: () => Effect.succeed([]),
        listPullRequestLinkCandidates: () => Effect.succeed([]),
      },
      workspaceSettingsService,
    });

    await Effect.runPromise(runTaskPullRequestSync(service, { workspaceId: "repo" }));

    expect(listOpen).not.toHaveBeenCalled();
    expect(readWorkspace).not.toHaveBeenCalled();
  });
});

describe("provider reads of the task pull request sync", () => {
  const linked = (number: number): PullRequest => ({
    ...linkedPullRequest("gitea"),
    number,
    url: `https://gitea.example.com/pr/${number}`,
  });
  const provided = (record: PullRequest): ProviderPullRequest => ({
    record,
    sourceBranch: `odt/${record.number}`,
    targetBranch: "main",
  });
  const candidate = (pullRequest: PullRequest) => ({
    id: `task-${pullRequest.number}`,
    status: "human_review",
    pullRequest,
    removeWorktreeOnClose: null,
  });
  const createSync = ({
    candidates,
    linkCandidates = () => [],
    ...port
  }: Pick<PullRequestProviderPort, "refresh"> &
    Partial<Pick<PullRequestProviderPort, "listOpen">> & {
      candidates: () => PullRequest[];
      linkCandidates?: () => string[];
    }) => {
    const writes: [string, PullRequest["state"] | undefined][] = [];
    const listOpen = mock(port.listOpen ?? (() => Effect.succeed([])));
    const refresh = mock(port.refresh);
    const provider = createProvider(
      giteaDescriptor,
      createPullRequestPort("gitea", { listOpen, refresh }),
    );
    const service = createTaskService({
      taskWorkflows: builtinTaskWorkflows,
      gitProviderResolver: Effect.runSync(createGitProviderResolver([provider])),
      taskMergeGit: {
        readWorkspace: ({ taskIds }) =>
          Effect.succeed({
            gitRepoPath: "/repo",
            taskWorktrees: taskIds.map((taskId) => ({ taskId, worktreePath: `/w/${taskId}` })),
            branchTips: taskIds.map((taskId) => ({
              ref: `refs/heads/${taskId.replace("task-", "odt/")}`,
              oid: "a",
              treeOid: "b",
              worktreePath: `/w/${taskId}`,
            })),
            claims: [],
          }),
      },
      taskStore: {
        listPullRequestSyncCandidates: () => Effect.sync(() => candidates().map(candidate)),
        listPullRequestLinkCandidates: () =>
          Effect.sync(() => linkCandidates().map((id) => ({ id, targetBranch: null }))),
        setPullRequest: ({ taskId, pullRequest }) =>
          Effect.sync(() => {
            writes.push([taskId, pullRequest?.state]);
            return true;
          }),
      },
      workspaceSettingsService,
    });
    return {
      listOpen,
      refresh,
      writes,
      run: () =>
        Effect.runPromise(Effect.result(runTaskPullRequestSync(service, { workspaceId: "repo" }))),
    };
  };
  const numbers = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

  test("reads one open list for many links, and reads alone only a pull request that is not in it", async () => {
    const all = numbers(30).map(linked);
    const sync = createSync({
      candidates: () => all,
      listOpen: () =>
        Effect.succeed(
          all
            // 7 closed, and 9 comes from a fork, which the list leaves out.
            .filter(({ number }) => number !== 7 && number !== 9)
            .map((record) =>
              provided(record.number === 4 ? { ...record, state: "draft" } : record),
            ),
        ),
      refresh: ({ linkedPullRequest: record }) =>
        Effect.succeed(
          provided(record.number === 7 ? { ...record, state: "closed_unmerged" } : record),
        ),
    });

    expect(await sync.run()).toMatchObject({
      _tag: "Success",
      success: { changedTaskIds: ["task-4", "task-7"], autoCloseFailures: [] },
    });
    expect(sync.writes).toEqual([
      ["task-4", "draft"],
      ["task-7", "closed_unmerged"],
    ]);
    expect(sync.listOpen).toHaveBeenCalledTimes(1);
    expect(sync.refresh.mock.calls.map(([input]) => input.linkedPullRequest.number)).toEqual([
      7, 9,
    ]);
  });

  test("reads one linked pull request alone, without the list", async () => {
    const sync = createSync({
      candidates: () => [linked(1)],
      refresh: ({ linkedPullRequest: record }) => Effect.succeed(provided(record)),
    });

    expect((await sync.run())._tag).toBe("Success");
    expect(sync.listOpen).not.toHaveBeenCalled();
    expect(sync.refresh).toHaveBeenCalledTimes(1);
  });

  test("follows a linked pull request to its new URL", async () => {
    const moved = (record: PullRequest) => ({ ...record, url: `${record.url}?moved` });
    const sync = createSync({
      candidates: () => numbers(5).map(linked),
      listOpen: () => Effect.succeed(numbers(5).map((number) => provided(moved(linked(number))))),
      refresh: ({ linkedPullRequest: record }) => Effect.succeed(provided(moved(record))),
    });

    expect((await sync.run())._tag).toBe("Success");
    expect(sync.writes).toHaveLength(5);
  });

  test.each(["unlinked or closed", "linked to a new record"] as const)(
    "does not write to a task that is %s after the read",
    async (change) => {
      let current = [linked(1), linked(2), linked(3)];
      const sync = createSync({
        candidates: () => current,
        refresh: ({ linkedPullRequest: record }) =>
          Effect.sync(() => {
            // The user changes tasks 1 and 2 while the provider answers.
            current =
              change === "unlinked or closed"
                ? [linked(3)]
                : [
                    { ...linked(1), updatedAt: "2026-12-01T00:00:00Z" },
                    { ...linked(2), updatedAt: "2026-12-01T00:00:00Z" },
                    linked(3),
                  ];
            // A merged read would close task 1.
            return provided({ ...record, state: record.number === 1 ? "merged" : "draft" });
          }),
      });

      expect(await sync.run()).toMatchObject({
        _tag: "Success",
        success: { changedTaskIds: ["task-3"], autoCloseFailures: [] },
      });
      expect(sync.writes).toEqual([["task-3", "draft"]]);
    },
  );

  test("links only a task that is still a link candidate after the read", async () => {
    let linkCandidates = ["task-1", "task-2"];
    const sync = createSync({
      candidates: () => [],
      linkCandidates: () => linkCandidates,
      listOpen: () =>
        Effect.sync(() => {
          // Task 1 closes, and task 3 loses its link, while the provider answers.
          linkCandidates = ["task-2", "task-3"];
          return numbers(3).map((number) => provided(linked(number)));
        }),
      refresh: () => unexpected(),
    });

    expect((await sync.run())._tag).toBe("Success");
    expect(sync.writes).toEqual([["task-2", "open"]]);
  });

  test("replaces a pull request that closed with the open one of the branch in one sync", async () => {
    const sync = createSync({
      candidates: () => [linked(1)],
      // The store offers the task only after the sync saved the closed state.
      linkCandidates: (): string[] => (sync.writes.length > 0 ? ["task-1"] : []),
      listOpen: () => Effect.succeed([{ ...provided(linked(8)), sourceBranch: "odt/1" }]),
      refresh: ({ linkedPullRequest: record }) =>
        Effect.succeed(provided({ ...record, state: "closed_unmerged" })),
    });

    expect((await sync.run())._tag).toBe("Success");
    expect(sync.writes).toEqual([
      ["task-1", "closed_unmerged"],
      ["task-1", "open"],
    ]);
    expect(sync.listOpen).toHaveBeenCalledTimes(1);
  });

  test("saves the earlier reads and then fails when a later read fails", async () => {
    const offline = new HostOperationError({ operation: "gh", message: "No network." });
    const sync = createSync({
      candidates: () => [linked(1), linked(2), linked(3)],
      refresh: ({ linkedPullRequest: record }) =>
        record.number === 2
          ? Effect.fail(offline)
          : Effect.succeed(provided({ ...record, state: "draft" })),
    });

    expect(await sync.run()).toMatchObject({
      _tag: "Failure",
      failure: { changes: { taskIds: ["task-1"], removedTaskIds: [] }, failure: offline },
    });
    expect(sync.writes).toEqual([["task-1", "draft"]]);
    expect(sync.refresh).toHaveBeenCalledTimes(2);
  });

  test("fails with the error of the open list and reads nothing else", async () => {
    const signedOut = new HostOperationError({ operation: "gh", message: "Run gh auth login." });
    const sync = createSync({
      candidates: () => numbers(5).map(linked),
      listOpen: () => Effect.fail(signedOut),
      refresh: () => unexpected(),
    });

    expect(await sync.run()).toMatchObject({ _tag: "Failure", failure: signedOut });
    expect(sync.listOpen).toHaveBeenCalledTimes(1);
    expect(sync.writes).toEqual([]);
  });
});
