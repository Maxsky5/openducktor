import { describe, expect, test } from "bun:test";
import { GITHUB_PROVIDER_DESCRIPTOR, type PullRequest } from "@openducktor/contracts";
import { azureDevOpsResolvedRepositoryIdentity } from "@openducktor/core";
import { Deferred, Effect, Fiber } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type {
  ProviderPullRequest,
  PullRequestProviderPort,
} from "../../../ports/git-provider-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import {
  gitProviderTestDouble,
  pullRequestProviderTestDouble,
  pullRequestSyncOf,
} from "../../../test-support/pull-request-sync-test-doubles";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { openWorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import {
  createWorkspaceSettingsServiceTestDouble,
  noWorktreeOwners,
} from "../../../test-support/service-test-doubles";
import { savedRepoSettingsReads } from "../../../test-support/repo-settings-test-doubles";
import { runWithTestClock } from "../../../test-support/test-clock";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  createTaskService,
  task,
} from "../test-support/task-workflow-harness";
import { createGitlabPullRequestPort } from "../../../adapters/git-providers/gitlab/pull-requests";
import {
  createFakeGitlab,
  gitlabTestRepository,
  PROJECT_ID,
  PROJECT_IDENTITY,
  PROJECT_WEB_URL,
} from "../../../adapters/git-providers/gitlab/test-support";
import { createAzureDevOpsPullRequestPort } from "../../../adapters/git-providers/azure-devops/pull-requests";
import type { CreateTaskSyncServiceInput } from "./task-sync-service";
import {
  createEventBus,
  createTaskSyncServiceForTest,
  syncWorkspace,
} from "./task-sync-service.test-support";

const WORKSPACE = { workspaceId: "repo" };
const PLACED = { runnerId: TEST_RUNNER_ID, pendingRunnerId: null };
const NEWER = "2026-05-10T00:00:00Z";
const linkedTo = (number: number): PullRequest => ({
  providerId: "github",
  number,
  url: `https://github.com/openai/openducktor/pull/${number}`,
  state: "open",
  createdAt: "2026-05-01T00:00:00Z",
  updatedAt: "2026-05-02T00:00:00Z",
});
const provided = (record: PullRequest): ProviderPullRequest => ({
  record,
  sourceBranch: `odt/task-${record.number}`,
  targetBranch: "main",
  headOid: "a",
});
const unused = (name: string) => () => Effect.die(new Error(`unexpected ${name}`));

const unusedTaskCleanup: TaskCleanupPort = {
  readTaskWorktree: unused("readTaskWorktree"),
  resolveOwnerPaths: unused("resolveOwnerPaths"),
  readTaskWorktrees: unused("readTaskWorktrees"),
  readTaskCheckout: unused("readTaskCheckout"),
  inspect: unused("inspect"),
  inspectImplementationReset: unused("inspectImplementationReset"),
  readResetSessions: unused("readResetSessions"),
  previewRemovedWorktrees: unused("previewRemovedWorktrees"),
  removeWorktrees: unused("removeWorktrees"),
  restoreTaskWorktree: unused("restoreTaskWorktree"),
  deleteBranches: unused("deleteBranches"),
  restoreBranches: unused("restoreBranches"),
  findMergedCloseTarget: unused("findMergedCloseTarget"),
  removeMergedCloseState: unused("removeMergedCloseState"),
};

type StoredTask = {
  status: string;
  pullRequest: PullRequest | null;
  sessions: string[];
  hasWorktree: boolean;
};

/** One real sync service, task step, and mutation gate over an in-memory store of linked tasks. */
const createRig = (
  links: readonly PullRequest[],
  provider: Pick<PullRequestProviderPort, "refresh"> & Partial<PullRequestProviderPort>,
  syncSessionPullRequests: CreateTaskSyncServiceInput["syncSessionPullRequests"] = () =>
    Effect.void,
) => {
  const tasks = new Map<string, StoredTask>(
    links.map((pullRequest, index) => [
      // A second task of a pull request.
      links.findIndex(({ number }) => number === pullRequest.number) < index
        ? `task-${pullRequest.number}-again`
        : `task-${pullRequest.number}`,
      {
        status: "human_review",
        pullRequest,
        sessions: ["finished-session"],
        hasWorktree: true,
      },
    ]),
  );
  const stored = (taskId: string) => {
    const found = tasks.get(taskId);
    if (!found) throw new Error(`Unknown task ${taskId}.`);
    return found;
  };
  const settings = { cleanupCommands: ["docker compose down"] };
  const stoppedSessions: string[] = [];
  const removals: Parameters<TaskCleanupPort["removeMergedCloseState"]>[0][] = [];
  const counts = { listOpen: 0, refresh: 0 };
  const listOpen = provider.listOpen ?? (() => Effect.succeed([]));
  const port = pullRequestProviderTestDouble({
    ...provider,
    listOpen: (input) => Effect.suspend(() => (counts.listOpen++, listOpen(input))),
    refresh: (input) => Effect.suspend(() => (counts.refresh++, provider.refresh(input))),
  });
  const config = () =>
    repoConfigFixture({
      hooks: { beforeWorktreeRemoval: settings.cleanupCommands },
    });
  const workspaceSettingsService = createWorkspaceSettingsServiceTestDouble(
    savedRepoSettingsReads(config),
  );
  const service = createTaskService({
    gitPort: createDirectMergeGitPort({ calls: [], ancestorResults: {} }),
    settingsConfig: createBuildSettingsConfig(),
    taskActivityGuard: {
      countLiveSessions: unused("live session count"),
      ensureNoUnresolvedHandoff: () => Effect.void,
      cleanupTaskSessions: ({ taskSessions }) =>
        Effect.sync(() => {
          for (const { sessions } of taskSessions)
            stoppedSessions.push(...sessions.map(({ externalSessionId }) => externalSessionId));
          return { stoppedSessionCount: taskSessions.length };
        }),
    },
    taskMergeGit: {
      readWorkspace: ({ taskIds }) =>
        Effect.sync(() => {
          const worktrees = taskIds.filter((taskId) => stored(taskId).hasWorktree);
          return {
            gitRepoPath: "/repo",
            taskWorktrees: worktrees.map((taskId) => ({ taskId, worktreePath: `/w/${taskId}` })),
            branchTips: worktrees.map((taskId) => ({
              ref: `refs/heads/odt/${taskId}`,
              oid: "a",
              treeOid: "b",
              worktreePath: `/w/${taskId}`,
            })),
            claims: [],
          };
        }),
    },
    taskCleanup: {
      ...unusedTaskCleanup,
      findMergedCloseTarget: ({ taskId }) =>
        Effect.succeed({ cleanupTarget: `/w/${taskId}`, removesTarget: true }),
      removeMergedCloseState: (input) =>
        Effect.sync(() => {
          removals.push(input);
        }),
    },
    taskStore: {
      listPullRequestSyncCandidates: () =>
        Effect.sync(() =>
          [...tasks].flatMap(([id, { status, pullRequest }]) =>
            status !== "closed" &&
            pullRequest &&
            (pullRequest.state === "open" || pullRequest.state === "draft")
              ? [{ id, status, pullRequest, removeWorktreeOnClose: true, ...PLACED }]
              : [],
          ),
        ),
      listPullRequestLinkCandidates: () =>
        Effect.sync(() =>
          [...tasks].flatMap(([id, { status, pullRequest }]) =>
            status !== "closed" && (!pullRequest || pullRequest.state === "closed_unmerged")
              ? [{ id, targetBranch: null, ...PLACED }]
              : [],
          ),
        ),
      setPullRequest: ({ taskId, pullRequest }) =>
        Effect.sync(() => {
          stored(taskId).pullRequest = pullRequest;
          return true;
        }),
      getTask: ({ taskId }) =>
        Effect.sync(() => task({ id: taskId, status: stored(taskId).status })),
      getTaskMetadata: ({ taskId }) =>
        Effect.sync(() => ({
          artifacts: {},
          agentSessions: stored(taskId).sessions.map((externalSessionId) =>
            createAgentSessionRecord({
              externalSessionId,
              workingDirectory: `/w/${taskId}`,
            }),
          ),
        })),
      transitionTask: ({ taskId, status }) =>
        Effect.sync(() => {
          stored(taskId).status = status;
          return task({ id: taskId, status });
        }),
    },
    taskWorktreeService: createDirectMergeTaskWorktreeService("/w/task-1"),
    worktreeOwners: noWorktreeOwners,
    workspaceSettingsService,
  });
  const sync = createTaskSyncServiceForTest({
    eventBus: createEventBus().eventBus,
    syncSessionPullRequests,
    openPullRequestPass: (workspaceId) =>
      openWorkspacePullRequestPass(
        {
          gitProviderResolver: {
            resolve: () =>
              Effect.succeed({
                ...gitProviderTestDouble(port),
                getDescriptor: () => ({ ...GITHUB_PROVIDER_DESCRIPTOR, id: port.providerId }),
              }),
          },
          workspaceSettingsService,
        },
        workspaceId,
      ).pipe(
        Effect.map((opening) =>
          opening.ran ? { ran: true as const, pass: pullRequestSyncOf(opening.pass) } : opening,
        ),
      ),
    taskService: {
      ...service,
      listTasks: ({ taskIds = [] }) => Effect.succeed(taskIds.map((id) => task({ id }))),
    },
    workspaceSettingsService: {
      listWorkspaces: () => Effect.succeed([syncWorkspace("/repo", WORKSPACE.workspaceId)]),
    },
  });
  const changes: Fiber.Fiber<void>[] = [];
  const syncOnce = Effect.result(sync.syncRepoPullRequests(WORKSPACE.workspaceId));
  return {
    tasks: { get: stored },
    settings,
    counts,
    stoppedSessions,
    removals,
    /** Sends a task change of the user while the provider answers, and lets it run if it can. */
    userChange: (change: () => void) =>
      Effect.forkDetach(
        sync.runMutation({ ...WORKSPACE, taskId: "task-1" }, Effect.sync(change)),
      ).pipe(
        Effect.map((running) => changes.push(running)),
        Effect.andThen(Effect.sleep(5)),
      ),
    /** Starts a sync at the same time as another sync or a task change of the user. */
    syncDuring: <A>(other: Effect.Effect<A>) =>
      runWithTestClock(Effect.all([other, syncOnce], { concurrency: "unbounded" })),
    syncOnce,
    gate: <A>(mutation: Effect.Effect<A>) => sync.runMutation(WORKSPACE, mutation),
    sync: () => runWithTestClock(syncOnce),
    settled: () => Effect.runPromise(Fiber.joinAll(changes)),
  };
};

describe("task changes during a pull request sync", () => {
  test.each(["an unlink", "a reset"] as const)("%s stays after the sync", async (change) => {
    const rig = createRig([linkedTo(1)], {
      listOpen: () => Effect.succeed([provided(linkedTo(1))]),
      refresh: () =>
        rig
          .userChange(() => {
            rig.tasks.get("task-1").pullRequest = null;
            if (change === "a reset") rig.tasks.get("task-1").status = "open";
          })
          .pipe(Effect.as(provided(linkedTo(1)))),
    });

    expect(await rig.sync()).toMatchObject({ _tag: "Success" });
    await rig.settled();
    expect(rig.tasks.get("task-1").pullRequest).toBeNull();
  });

  test("a merged close runs the cleanup commands that the user saved before the sync started its writes", async () => {
    const rig = createRig([linkedTo(1)], {
      refresh: () => Effect.succeed(provided({ ...linkedTo(1), state: "merged", mergedAt: NEWER })),
    });
    const save = rig.gate(
      Effect.sleep(20).pipe(
        Effect.andThen(
          Effect.sync(() => {
            rig.settings.cleanupCommands = [];
          }),
        ),
      ),
    );

    const [, result] = await rig.syncDuring(save);
    expect(result._tag).toBe("Success");
    expect(rig.removals.map(({ beforeWorktreeRemoval }) => beforeWorktreeRemoval)).toEqual([[]]);
  });

  test("a manual sync keeps its merge result when an older read of another sync ends first", async () => {
    let reads = 0;
    const rig = createRig([linkedTo(1)], {
      refresh: () =>
        Effect.suspend(() => {
          reads += 1;
          return reads === 1
            ? Effect.sleep(20).pipe(
                Effect.as(provided({ ...linkedTo(1), updatedAt: "2026-05-05T00:00:00Z" })),
              )
            : Effect.sleep(40).pipe(
                Effect.as(
                  provided({
                    ...linkedTo(1),
                    state: "merged",
                    updatedAt: NEWER,
                    mergedAt: NEWER,
                  }),
                ),
              );
        }),
    });

    const [timed, manual] = await rig.syncDuring(rig.syncOnce);
    expect(timed._tag).toBe("Success");
    expect(manual._tag).toBe("Success");
    expect(rig.tasks.get("task-1").pullRequest?.state).toBe("merged");
    expect(rig.tasks.get("task-1").status).toBe("closed");
  });

  test("a merged close never stops work that started after the provider read", async () => {
    const rig = createRig([linkedTo(1)], {
      refresh: () =>
        rig
          .userChange(() => {
            // The host starts no work on a closed task.
            const current = rig.tasks.get("task-1");
            if (current.status === "closed") return;
            current.status = "in_progress";
            current.sessions.push("new-builder-session");
          })
          .pipe(Effect.as(provided({ ...linkedTo(1), state: "merged", mergedAt: NEWER }))),
    });

    expect(await rig.sync()).toMatchObject({ _tag: "Success" });
    await rig.settled();
    expect(rig.stoppedSessions).toEqual(["finished-session"]);
    expect(rig.removals).toHaveLength(1);
  });
});

test("a closed pull request reads no open list when no task can get a link", async () => {
  const rig = createRig([linkedTo(1)], {
    refresh: () =>
      Effect.succeed(
        provided({ ...linkedTo(1), state: "closed_unmerged", updatedAt: NEWER, closedAt: NEWER }),
      ),
  });
  rig.tasks.get("task-1").hasWorktree = false;

  expect(await rig.sync()).toMatchObject({ _tag: "Success" });
  expect(rig.tasks.get("task-1").pullRequest?.state).toBe("closed_unmerged");
  expect(rig.counts).toEqual({ listOpen: 0, refresh: 1 });
});

describe("a link of another repository", () => {
  const numbers = [1, 2, 3, 4, 5];
  /**
   * A single read starts only after the open list that the sync reads has ended. A sync that uses
   * rows of the open list after the first link then has them first.
   */
  const withSlowReads = (port: PullRequestProviderPort): PullRequestProviderPort => {
    const openLists: Deferred.Deferred<void>[] = [];
    return {
      ...port,
      listOpen: (input) =>
        Effect.suspend(() => {
          const ended = Deferred.makeUnsafe<void>();
          openLists.push(ended);
          return port.listOpen(input).pipe(Effect.ensuring(Deferred.succeed(ended, undefined)));
        }),
      refresh: (input) =>
        // The yield lets a list that starts together with this read count too.
        Effect.yieldNow.pipe(
          Effect.andThen(Effect.suspend(() => Effect.forEach(openLists, Deferred.await))),
          Effect.andThen(port.refresh(input)),
        ),
    };
  };
  const expectRejected = async (
    links: PullRequest[],
    port: PullRequestProviderPort,
    message: string,
  ) => {
    const rig = createRig(links, withSlowReads(port));
    const result = await rig.sync();
    expect(result._tag === "Failure" && result.failure.message).toContain(message);
    for (const link of links.slice(1))
      expect(rig.tasks.get(`task-${link.number}`).pullRequest).toEqual(link);
  };

  const gitlab = (count: number) => {
    const row = (iid: number) => ({
      iid,
      title: `Merge request ${iid}`,
      description: "",
      state: "opened",
      draft: false,
      source_branch: `odt/task-${iid}`,
      target_branch: "main",
      source_project_id: PROJECT_ID,
      target_project_id: PROJECT_ID,
      web_url: `${PROJECT_WEB_URL}/-/merge_requests/${iid}`,
      created_at: "2026-05-01T00:00:00Z",
      updated_at: NEWER,
    });
    const path = `GET /projects/${PROJECT_ID}/merge_requests`;
    const rows = Array.from({ length: count }, (_, index) => index + 1);
    const { client, requests } = createFakeGitlab({
      [path]: { json: rows.map(row) },
      ...Object.fromEntries(rows.map((iid) => [`${path}/${iid}`, { json: row(iid) }])),
    });
    const port = createGitlabPullRequestPort({
      client,
      repositoryPort: {
        detectRepository: unused("detectRepository"),
        getRepository: () => Effect.succeed(gitlabTestRepository),
        getMapping: unused("getMapping"),
      },
    });
    return { port, requests };
  };

  test("GitLab: a new project with the same URL does not replace the stored identity", async () => {
    await expectRejected(
      numbers.map((number) => ({
        ...linkedTo(number),
        providerId: "gitlab",
        url: `${PROJECT_WEB_URL}/-/merge_requests/${number}`,
        // Only the first link belongs to the project that exists now.
        repositoryIdentity: number === 1 ? PROJECT_IDENTITY : `${PROJECT_IDENTITY}0`,
      })),
      gitlab(5).port,
      "belongs to another project",
    );
  });

  test("GitLab: a sync with a cold cache looks up the project once", async () => {
    const { port, requests } = gitlab(6);
    const links = [1, 2, 3, 4, 5, 6].map((number): PullRequest => ({
      ...linkedTo(number),
      providerId: "gitlab",
      url: `${PROJECT_WEB_URL}/-/merge_requests/${number}`,
      repositoryIdentity: PROJECT_IDENTITY,
    }));

    expect(await createRig(links, port).sync()).toMatchObject({ _tag: "Success" });
    // One project lookup and one read for each link.
    expect(requests).toHaveLength(7);
  });

  test("Azure DevOps: a link without a repository identity stays as it is", async () => {
    const repository = {
      providerId: "azure_devops" as const,
      deployment: "services" as const,
      serviceUrl: "https://dev.azure.com",
      organization: "OpenDucktor",
      project: "Desktop",
      name: "app",
    };
    const resolved = {
      id: "repository-1",
      name: "app",
      project: { id: "project-1", name: "Desktop" },
    };
    const row = (number: number) => ({
      pullRequestId: number,
      status: "active",
      isDraft: false,
      sourceRefName: `refs/heads/odt/task-${number}`,
      targetRefName: "refs/heads/main",
      creationDate: NEWER,
      repository: resolved,
    });
    await expectRejected(
      numbers.map((number) => {
        const link: PullRequest = {
          ...linkedTo(number),
          providerId: "azure_devops",
          url: `https://dev.azure.com/OpenDucktor/Desktop/_git/app/pullrequest/${number}`,
        };
        if (number === 1)
          link.repositoryIdentity = azureDevOpsResolvedRepositoryIdentity({
            ...repository,
            projectId: "project-1",
            repositoryId: "repository-1",
          });
        return link;
      }),
      createAzureDevOpsPullRequestPort({
        client: {
          request: (_workspace, _repository, { path }) => {
            const number = /pullrequests\/(\d+)$/u.exec(path)?.[1];
            return Effect.succeed({
              body: number === undefined ? resolved : row(Number(number)),
              continuationToken: null,
            });
          },
          readOffsetPages: () => Effect.succeed(numbers.map(row)),
          readOffsetPage: unused("readOffsetPage"),
          readContinuationPages: unused("readContinuationPages"),
        },
        repositoryPort: {
          detectRepository: unused("detectRepository"),
          getRepository: () => Effect.succeed(repository),
          getMapping: unused("getMapping"),
        },
      }),
      "has no repository identity",
    );
  });
});

test("two tasks of a pull request that closes during the sync both keep the closed state", async () => {
  let state: PullRequest["state"] = "open";
  const closing = (number: number): PullRequest =>
    number === 3 && state !== "open"
      ? { ...linkedTo(3), state, updatedAt: NEWER, closedAt: NEWER }
      : linkedTo(number);
  const rig = createRig([1, 2, 3, 4, 5, 3].map(linkedTo), {
    // The list shows the state at its start, and it is slower than the single reads.
    listOpen: () =>
      Effect.suspend(() => {
        const rows = [1, 2, 3, 4, 5]
          .map(closing)
          .filter((record) => record.state === "open")
          .map(provided);
        return Effect.sleep(60).pipe(Effect.as(rows));
      }),
    refresh: ({ linkedPullRequest }) =>
      Effect.sleep(5).pipe(
        Effect.andThen(
          Effect.sync(() => {
            state = "closed_unmerged";
            return provided(closing(linkedPullRequest.number));
          }),
        ),
      ),
  });

  expect(await rig.sync()).toMatchObject({ _tag: "Success" });
  expect(rig.tasks.get("task-3").pullRequest?.state).toBe("closed_unmerged");
  expect(rig.tasks.get("task-3-again").pullRequest?.state).toBe("closed_unmerged");
});

test.each([
  ["just enough requests", 5, "Success"],
  ["too few requests", 3, "Failure"],
] as const)("with %s left, each request refreshes a link", async (_name, quota, result) => {
  let left: number = quota;
  const request = <A>(answer: A) =>
    Effect.suspend(() => {
      left -= 1;
      return left < 0
        ? Effect.fail(
            new HostOperationError({ operation: "gh", message: "API rate limit exceeded" }),
          )
        : Effect.sleep(5).pipe(Effect.as(answer));
    });
  const rig = createRig([1, 2, 3, 4, 5].map(linkedTo), {
    // Each of the three pages uses a request.
    listOpen: () => request([]).pipe(Effect.andThen(request([])), Effect.andThen(request([]))),
    refresh: ({ linkedPullRequest }) =>
      request(provided({ ...linkedPullRequest, state: "draft", updatedAt: NEWER })),
  });

  const outcome = await rig.sync();
  expect<string>(outcome._tag).toBe(result);
  if (outcome._tag === "Failure") expect(outcome.failure.message).toBe("API rate limit exceeded");
  const refreshed = [1, 2, 3, 4, 5].filter(
    (number) => rig.tasks.get(`task-${number}`).pullRequest?.state === "draft",
  );
  expect(refreshed).toEqual([1, 2, 3, 4, 5].slice(0, quota));
});

test("the session step is the only reader of the open list when no task needs it", async () => {
  const rig = createRig(
    [1, 2, 3, 4, 5].map(linkedTo),
    {
      listOpen: () => Effect.sleep(60).pipe(Effect.as([])),
      refresh: ({ linkedPullRequest }) =>
        Effect.sleep(2).pipe(Effect.as(provided(linkedPullRequest))),
    },
    ({ checkouts }) =>
      checkouts.get(TEST_RUNNER_ID)!.read.pipe(
        Effect.flatMap((pass) => pass.findOpenForBranch("odt/session", { branch: "main" })),
        Effect.asVoid,
      ),
  );

  expect(await rig.sync()).toMatchObject({ _tag: "Success" });
  expect(rig.counts).toEqual({ listOpen: 1, refresh: 5 });
});

test("a first link that fails costs one read", async () => {
  const rig = createRig([1, 2, 3, 4, 5, 6].map(linkedTo), {
    refresh: () =>
      Effect.sleep(5).pipe(
        Effect.andThen(
          Effect.fail(new HostOperationError({ operation: "gh", message: "Timed out." })),
        ),
      ),
  });

  expect(await rig.sync()).toMatchObject({ _tag: "Failure" });
  expect(rig.counts.refresh).toBe(1);
});

test("the sync reads the links after a merged task again when that task is closed", async () => {
  // Pull request 4 becomes a draft while the sync removes the worktree of task 2.
  let worktreeRemoved = false;
  const rig = createRig([1, 2, 3, 4, 5].map(linkedTo), {
    refresh: ({ linkedPullRequest }) =>
      // The merge answers last, so the reads after it are done before the close starts.
      Effect.sleep(linkedPullRequest.number === 2 ? 20 : 5).pipe(
        Effect.andThen(
          Effect.sync(() => {
            worktreeRemoved ||= rig.removals.length > 0;
            if (linkedPullRequest.number === 2)
              return provided({ ...linkedPullRequest, state: "merged", mergedAt: NEWER });
            return provided(
              linkedPullRequest.number === 4 && worktreeRemoved
                ? { ...linkedPullRequest, state: "draft", updatedAt: NEWER }
                : linkedPullRequest,
            );
          }),
        ),
      ),
  });

  expect(await rig.sync()).toMatchObject({ _tag: "Success" });
  expect(rig.tasks.get("task-2").status).toBe("closed");
  expect(rig.tasks.get("task-4").pullRequest?.state).toBe("draft");
});
