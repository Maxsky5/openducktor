import {
  runTaskPullRequestSync,
  syncTasks,
} from "../../test-support/pull-request-sync-test-doubles";
import {
  createExistingPathsFilesystemTestDouble,
  noWorktreeOwners,
} from "../../test-support/service-test-doubles";
import { blockSharedSettings } from "../../test-support/repo-settings-test-doubles";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";
import { builtinTaskWorkflows, reviewTaskWorkflows } from "../../test-support/task-workflows";
import { Effect } from "effect";
import { z } from "zod";
import {
  BACKGROUND_OPERATION_PR_ALREADY_LINKED,
  SHARED_SETTING_NAMES,
} from "@openducktor/contracts";
import {
  createBackgroundOperationProgress,
  CurrentBackgroundOperation,
  operationFailure,
} from "../operation-progress/background-operation-progress";
import { GithubProviderAdapter } from "../../adapters/git-providers/github/provider-adapter";
import { createToolDiscoveryAdapter } from "../../adapters/system/tool-discovery";
import { TaskPolicyError } from "../../domain/task";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { SystemCommandPort } from "../../ports/system-command-port";
import { createGitProviderResolver } from "../git/git-provider-resolver";
import { TaskMutationProgressFailure } from "./task-mutation-progress-failure";
import { createRuntimeTaskActivityGuard } from "./runtime-task-activity-guard";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createBuildStartWorktreeFiles,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  createPullRequestDetectSystemCommands,
  createPullRequestSyncSystemCommands,
  createPullRequestUpsertSystemCommands,
  createRuntimeRegistryPort,
  createSystemCommandPort,
  createTaskService,
  createTaskServiceWithMutationProgress,
  extendGitPort,
  githubWorkspaceSettings,
  githubPullListPayload,
  githubPullResponsePayload,
  pullRequest,
  type TaskActivityGuardPort,
  type TaskStorePort,
  task,
} from "./test-support/task-workflow-harness";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { serviceOnTestRunner } from "../../test-support/test-runner";

const linkedPullRequest = {
  providerId: "github" as const,
  number: 42,
  url: "https://github.com/openai/openducktor/pull/42",
  state: "open" as const,
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-02T00:00:00.000Z",
};
/** The GitHub response for `linkedPullRequest` after its merge. */
const mergedPullRequestPayload = githubPullResponsePayload({
  number: linkedPullRequest.number,
  state: "closed",
  mergedAt: "2026-05-10T11:00:00.000Z",
  updatedAt: "2026-05-10T11:00:00.000Z",
});

/** A guard that sees no live session and records which task sessions the closure releases. */
const createReleasingActivityGuard = (calls: unknown[]): TaskActivityGuardPort => ({
  countLiveSessions: () => Effect.die(new Error("unexpected live session count")),
  ensureNoUnresolvedHandoff: () => Effect.void,
  cleanupTaskSessions: (input) =>
    Effect.sync(() => {
      calls.push({
        type: "releaseSessions",
        sessionIds: input.taskSessions.flatMap((entry) =>
          entry.sessions.map((session) => session.externalSessionId),
        ),
      });
      return { stoppedSessionCount: 0 };
    }),
});

const createGithubTaskService = (
  input: Parameters<typeof createTaskService>[0],
  remotes = [{ name: "origin", url: "git@github.com:openai/openducktor.git" }],
) => {
  if (!input.systemCommands) {
    throw new Error("GitHub task tests require system commands.");
  }
  const gitPort = extendGitPort(input.gitPort ?? createDirectMergeGitPort({ calls: [] }), {
    listRemotes: () => Effect.succeed(remotes),
  });
  const { systemCommands } = input;
  const toolDiscovery = createToolDiscoveryAdapter({ systemCommands });
  const gitProviderResolver = Effect.runSync(
    createGitProviderResolver([
      new GithubProviderAdapter({ gitPort, systemCommands, toolDiscovery }),
    ]),
  );
  return createTaskService({
    workspaceSettingsService: githubWorkspaceSettings,
    ...input,
    gitPort,
    gitProviderResolver,
  });
};

describe("createTaskService pull requests", () => {
  test("detects and links an existing open pull request for the task branch", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "get", input });
          // Pull request management needs no workflow event, so a blocked task can detect.
          return task({ status: "blocked" });
        }),
      getTaskMetadata: (input) =>
        Effect.sync(() => {
          calls.push({ type: "metadata", input });
          return {
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            agentSessions: [],
          };
        }),
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    const service = createGithubTaskService({
      gitPort: createDirectMergeGitPort({
        calls,
        currentBranches: {
          "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
        },
      }),
      systemCommands: createPullRequestDetectSystemCommands({
        calls,
        openPayload: githubPullListPayload([{ number: 42 }]),
      }),
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
    });
    await expect(
      Effect.runPromise(service.detectPullRequest({ workspaceId: "repo", taskId: "task-1" })),
    ).resolves.toMatchObject({
      outcome: "linked",
      pullRequest: {
        providerId: "github",
        number: 42,
        state: "open",
        url: "https://github.com/openai/openducktor/pull/42",
      },
    });
    expect(calls).toContainEqual({
      type: "setPullRequest",
      input: {
        workspaceId: "repo",
        taskId: "task-1",
        pullRequest: expect.objectContaining({ number: 42, state: "open" }),
      },
    });
  });
  test("detectPullRequest rejects a closed task with a task policy error", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask() {
        return Effect.succeed(task({ status: "closed" }));
      },
    };
    const service = createTaskService({
      gitPort: createDirectMergeGitPort({ calls }),
      systemCommands: createPullRequestDetectSystemCommands({
        calls,
        openPayload: githubPullListPayload([]),
      }),
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService(null),
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
      }),
    });

    const error = await Effect.runPromise(
      Effect.flip(service.detectPullRequest({ workspaceId: "repo", taskId: "task-1" })),
    );

    expect(error).toBeInstanceOf(TaskPolicyError);
    if (!(error instanceof TaskPolicyError)) throw error;
    expect(error.code).toBe("TASK_POLICY_ERROR");
  });
  test("links a pull request by number after fetching provider metadata", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "get", input });
          // Pull request management needs no workflow event, so a ready task can link.
          return task({ status: "ready_for_dev" });
        }),
      getTaskMetadata: (input) =>
        Effect.sync(() => {
          calls.push({ type: "metadata", input });
          return {
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            agentSessions: [],
          };
        }),
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    const service = createGithubTaskService({
      gitPort: createDirectMergeGitPort({ calls }),
      systemCommands: createPullRequestSyncSystemCommands({
        calls,
        payload: githubPullResponsePayload({ number: 42 }),
      }),
      taskStore,
    });
    await expect(
      Effect.runPromise(
        service.linkPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          number: 42,
        }),
      ),
    ).resolves.toMatchObject({
      providerId: "github",
      number: 42,
      url: "https://github.com/openai/openducktor/pull/42",
      state: "open",
    });
    expect(calls).toContainEqual({
      type: "setPullRequest",
      input: {
        workspaceId: "repo",
        taskId: "task-1",
        pullRequest: expect.objectContaining({ number: 42, state: "open" }),
      },
    });
  });
  describe("links a pull request to a task that has one", () => {
    const ownPullRequest = { ...pullRequest(), number: 141, state: "open" as const };
    const createLinkedTaskService = (calls: unknown[], commands: string[][]) =>
      createGithubTaskService({
        taskStore: {
          getTask: () => Effect.succeed(task({ status: "ai_review" })),
          getTaskMetadata: () =>
            Effect.succeed({ artifacts: {}, agentSessions: [], pullRequest: ownPullRequest }),
          setPullRequest: (input) =>
            Effect.sync(() => {
              calls.push(input);
              return true;
            }),
        },
        systemCommands: createSystemCommandPort({
          runCommandAllowFailure: (command, args) => {
            commands.push([command, ...args]);
            return Effect.die(new Error(`unexpected command: ${command} ${args.join(" ")}`));
          },
        }),
      });
    const link = (calls: unknown[], commands: string[][], number: number) =>
      createLinkedTaskService(calls, commands).linkPullRequest({
        workspaceId: "repo",
        taskId: "task-1",
        number,
      });

    test("returns the linked pull request without a provider call for its own number", async () => {
      const calls: unknown[] = [];
      const commands: string[][] = [];
      await expect(Effect.runPromise(link(calls, commands, 141))).resolves.toEqual(ownPullRequest);
      expect(commands).toEqual([]);
      expect(calls).toEqual([]);
    });

    test("rejects another number and names the linked pull request", async () => {
      const calls: unknown[] = [];
      const commands: string[][] = [];
      const error = await Effect.runPromise(Effect.flip(link(calls, commands, 143)));
      expect(error).toBeInstanceOf(HostValidationError);
      expect(error.message).toBe(
        "Task task-1 already has pull request #141. Unlink it in the task details before you link #143.",
      );
      expect(commands).toEqual([]);
      expect(calls).toEqual([]);
    });
  });

  test("detects a merged pull request without linking metadata", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    await expect(
      Effect.runPromise(
        createGithubTaskService({
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: {
              "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
            },
          }),
          systemCommands: createPullRequestDetectSystemCommands({
            calls,
            allPayload: githubPullListPayload([
              {
                number: 12,
                state: "closed",
                mergedAt: "2026-05-10T11:00:00.000Z",
                updatedAt: "2026-05-10T11:00:00.000Z",
              },
            ]),
          }),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        }).detectPullRequest({ workspaceId: "repo", taskId: "task-1" }),
      ),
    ).resolves.toMatchObject({
      outcome: "merged",
      pullRequest: {
        providerId: "github",
        number: 12,
        state: "merged",
      },
    });
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "setPullRequest" }));
  });
  test("reports not_found when no pull request matches the task branch", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
    };
    await expect(
      Effect.runPromise(
        createGithubTaskService({
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: {
              "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
            },
          }),
          systemCommands: createPullRequestDetectSystemCommands({ calls }),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        }).detectPullRequest({ workspaceId: "repo", taskId: "task-1" }),
      ),
    ).resolves.toEqual({
      outcome: "not_found",
      sourceBranch: "odt/task-1",
      targetBranch: "main",
    });
  });
  test("creates a pull request from a clean task worktree", async () => {
    const calls: unknown[] = [];
    const taskLinkFailure = new HostOperationError({
      operation: "task-store.set-pull-request",
      message: "task store unavailable",
    });
    let rejectTaskLink = false;
    let rejectProviderWrite = false;
    const successfulSystemCommands = createPullRequestUpsertSystemCommands({
      calls,
      payload: githubPullResponsePayload({ number: 77 }),
    });
    const systemCommands: SystemCommandPort = {
      ...successfulSystemCommands,
      runCommandAllowFailure(command, args, options) {
        if (
          rejectProviderWrite &&
          args.includes("--method") &&
          (args.includes("POST") || args.includes("PATCH"))
        ) {
          return Effect.succeed({ ok: true, stdout: "{}", stderr: "" });
        }
        return successfulSystemCommands.runCommandAllowFailure(command, args, options);
      },
    };
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
      setPullRequest(input) {
        if (rejectTaskLink) return Effect.fail(taskLinkFailure);
        return Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        });
      },
    };
    const service = createGithubTaskService({
      gitPort: extendGitPort(
        createDirectMergeGitPort({
          calls,
          currentBranches: {
            "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
          },
        }),
        {
          getStatus: (workingDir) =>
            Effect.sync(() => {
              calls.push({ type: "status", workingDir });
              return [];
            }),
          suggestedSquashCommitMessage: () => Effect.succeed(undefined),
          pushBranch(workingDir, branch, options) {
            return Effect.sync(() => {
              calls.push({ type: "push", workingDir, branch, options });
              return {
                outcome: "pushed",
                remote: options?.remote ?? "origin",
                branch,
                output: "",
              };
            });
          },
        },
      ),
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(
        new Set(["/repo", "/worktrees/repo/task-1"]),
      ),
      systemCommands,
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
    });
    await expect(
      Effect.runPromise(
        service.upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Create PR", body: "Body" },
        }),
      ),
    ).resolves.toMatchObject({
      providerId: "github",
      number: 77,
      state: "open",
    });
    expect(calls).toContainEqual({
      type: "push",
      workingDir: "/worktrees/repo/task-1",
      branch: "odt/task-1",
      options: { remote: "origin", setUpstream: true, forceWithLease: false },
    });
    expect(calls).toContainEqual(
      expect.objectContaining({
        type: "command",
        args: expect.arrayContaining([
          "POST",
          "repos/openai/openducktor/pulls",
          "title=Create PR",
          "head=odt/task-1",
          "base=main",
          "body=Body",
        ]),
      }),
    );
    const resolvedGhCheckSchema = z
      .object({ type: z.literal("resolveCommand"), command: z.literal("gh") })
      .passthrough();
    const resolvedGhChecks = calls.filter((call) => resolvedGhCheckSchema.safeParse(call).success);
    expect(resolvedGhChecks).toHaveLength(1);
    expect(calls).toContainEqual({
      type: "setPullRequest",
      input: {
        workspaceId: "repo",
        taskId: "task-1",
        pullRequest: expect.objectContaining({ number: 77, state: "open" }),
      },
    });

    rejectTaskLink = true;
    const failure = await Effect.runPromise(
      service
        .upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Create PR", body: "Body" },
        })
        .pipe(Effect.flip),
    );
    expect(failure).toBe(taskLinkFailure);

    rejectTaskLink = false;
    rejectProviderWrite = true;
    const providerFailure = await Effect.runPromise(
      service
        .upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Create PR", body: "Body" },
        })
        .pipe(Effect.flip),
    );
    expect(providerFailure).toBeInstanceOf(HostValidationError);
    expect(providerFailure.message).toContain("GitHub pull request response field number");
  });
  test("updates an existing editable pull request", async () => {
    const calls: unknown[] = [];
    const existingPullRequest = { ...linkedPullRequest, state: "draft" as const };
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          pullRequest: existingPullRequest,
          agentSessions: [],
        }),
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    await expect(
      Effect.runPromise(
        createGithubTaskService({
          gitPort: extendGitPort(
            createDirectMergeGitPort({
              calls,
              currentBranches: {
                "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
              },
            }),
            {
              suggestedSquashCommitMessage: () => Effect.succeed(undefined),
              pushBranch(workingDir, branch, options) {
                return Effect.sync(() => {
                  calls.push({ type: "push", workingDir, branch, options });
                  return {
                    outcome: "pushed",
                    remote: options?.remote ?? "origin",
                    branch,
                    output: "",
                  };
                });
              },
            },
          ),
          settingsConfig: createBuildSettingsConfig(),
          filesystem: createExistingPathsFilesystemTestDouble(
            new Set(["/repo", "/worktrees/repo/task-1"]),
          ),
          systemCommands: createPullRequestUpsertSystemCommands({
            calls,
            payload: githubPullResponsePayload({ number: 42, draft: true }),
          }),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        }).upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Updated PR", body: "Body" },
        }),
      ),
    ).resolves.toMatchObject({
      providerId: "github",
      number: 42,
      state: "draft",
    });
    expect(calls).toContainEqual(
      expect.objectContaining({
        type: "command",
        args: expect.arrayContaining([
          "PATCH",
          "repos/openai/openducktor/pulls/42",
          "title=Updated PR",
          "body=Body",
        ]),
      }),
    );
  });
  test("rejects pull request upsert from a dirty task worktree", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
    };
    await expect(
      Effect.runPromise(
        createTaskService({
          gitPort: extendGitPort(
            createDirectMergeGitPort({
              calls,
              currentBranches: {
                "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
              },
            }),
            {
              getStatus: () =>
                Effect.succeed([{ path: "src/main.ts", status: "modified", staged: false }]),
              suggestedSquashCommitMessage: () => Effect.succeed(undefined),
            },
          ),
          settingsConfig: createBuildSettingsConfig(),
          filesystem: createExistingPathsFilesystemTestDouble(
            new Set(["/repo", "/worktrees/repo/task-1"]),
          ),
          systemCommands: createPullRequestUpsertSystemCommands({
            calls,
            payload: githubPullResponsePayload({ number: 77 }),
          }),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
          workspaceSettingsService: githubWorkspaceSettings,
        }).upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Create PR", body: "Body" },
        }),
      ),
    ).rejects.toThrow(
      "Human approval is blocked because the task worktree has 1 uncommitted file. Commit or discard it before merging or opening a pull request.",
    );
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "push" }));
  });
  test("rejects pull request upsert when direct merge metadata exists", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "human_review" })),
      getTaskMetadata() {
        return Effect.sync(() => {
          return {
            artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
            directMerge: {
              method: "squash",
              sourceBranch: "odt/task-1",
              targetBranch: { branch: "main" },
              mergedAt: "2026-05-10T11:00:00.000Z",
            },
            agentSessions: [],
          };
        });
      },
    };
    await expect(
      Effect.runPromise(
        createTaskService({
          gitPort: createDirectMergeGitPort({ calls }),
          settingsConfig: createBuildSettingsConfig(),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
          systemCommands: createPullRequestUpsertSystemCommands({
            calls,
            payload: githubPullResponsePayload({ number: 77 }),
          }),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
          workspaceSettingsService: createBuildWorkspaceSettingsService({
            workspaceId: "repo",
            repoPath: "/repo",
            hooks: { beforeWorktreeRemoval: [] },
          }),
        }).upsertPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          content: { title: "Create PR", body: "Body" },
        }),
      ),
    ).rejects.toThrow(
      "A local direct merge is already recorded for task task-1. Finish or discard that direct merge workflow before opening a pull request.",
    );
  });
  const reviewWorkflow = createReviewTaskWorkflow();
  const syncWorkflows = {
    "Spec, Plan, Build": {
      taskWorkflows: builtinTaskWorkflows,
      fields: { status: "human_review" },
      role: "build",
    },
    "a workflow without merge events": {
      taskWorkflows: reviewTaskWorkflows,
      fields: {
        status: "approval",
        issueType: "feature",
        workflow: reviewWorkflow.reference,
        artifactSummary: reviewWorkflow.emptyArtifactSummary(),
      },
      role: "writer",
    },
  } as const;
  for (const [removeWorktreeOnClose, workflowName] of [
    [null, "Spec, Plan, Build"],
    [false, "Spec, Plan, Build"],
    [null, "a workflow without merge events"],
  ] as const) {
    const { taskWorkflows, fields, role } = syncWorkflows[workflowName];
    test(`syncs a merged linked pull request and closes the task of ${workflowName} with removeWorktreeOnClose ${removeWorktreeOnClose}`, async () => {
      const calls: unknown[] = [];
      const buildSession = createAgentSessionRecord({
        role,
        workingDirectory: "/worktrees/repo/task-1",
      });
      const taskStore: TaskStorePort = {
        listPullRequestSyncCandidates(input) {
          return Effect.sync(() => {
            calls.push({ type: "syncCandidates", input });
            return [
              {
                id: "task-1",
                status: fields.status,
                runnerId: TEST_RUNNER_ID,
                pendingRunnerId: null,
                pullRequest: linkedPullRequest,
                removeWorktreeOnClose,
              },
            ];
          });
        },
        listTasks: (input) =>
          Effect.sync(() => {
            calls.push({ type: "list", input });
            return [
              task({
                ...fields,
                pullRequest: linkedPullRequest,
                removeWorktreeOnClose,
              }),
            ];
          }),
        getTaskMetadata: (input) =>
          Effect.sync(() => {
            calls.push({ type: "metadata", input });
            return {
              artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
              agentSessions: [buildSession],
            };
          }),
        setPullRequest: (input) =>
          Effect.sync(() => {
            calls.push({ type: "setPullRequest", input });
            return true;
          }),
        transitionTask: (input) =>
          Effect.sync(() => {
            calls.push({ type: "transition", input });
            return task({ ...fields, status: input.status });
          }),
      };
      await expect(
        Effect.runPromise(
          runTaskPullRequestSync(
            createGithubTaskService({
              taskWorkflows,
              gitPort: createDirectMergeGitPort({
                calls,
                currentBranches: {
                  "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
                },
                branches: {
                  "/repo": [
                    { name: "main", isCurrent: true, isRemote: false },
                    { name: "odt/task-1", isCurrent: false, isRemote: false },
                  ],
                },
                ancestorResults: { "/repo|odt/task-1|main": true },
              }),
              settingsConfig: createBuildSettingsConfig(),
              filesystem: createExistingPathsFilesystemTestDouble(
                new Set(["/repo", "/worktrees/repo/task-1"]),
              ),
              systemCommands: createPullRequestSyncSystemCommands({
                calls,
                payload: mergedPullRequestPayload,
              }),
              taskActivityGuard: createReleasingActivityGuard(calls),
              taskStore,
              taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
              worktreeOwners: noWorktreeOwners,
              worktreeFiles: createBuildStartWorktreeFiles(calls),
            }),
            { workspaceId: "repo" },
          ),
        ),
      ).resolves.toEqual({ changedTaskIds: ["task-1"], autoCloseFailures: [] });
      expect(calls).toContainEqual({
        type: "setPullRequest",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          pullRequest: expect.objectContaining({ number: 42, state: "merged" }),
        },
      });
      expect(calls).toContainEqual({
        type: "transition",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          status: "closed",
          cause: {},
        },
      });
      const cleanupCallSchema = z
        .object({ type: z.enum(["removeWorktree", "deleteLocalBranch"]) })
        .passthrough();
      const cleanupCalls = calls.filter((call) => cleanupCallSchema.safeParse(call).success);
      // The closure releases the task sessions, also when it keeps the worktree.
      const releaseIndex = calls.findIndex(
        (call) =>
          JSON.stringify(call) ===
          JSON.stringify({ type: "releaseSessions", sessionIds: [buildSession.externalSessionId] }),
      );
      expect(releaseIndex).toBeGreaterThan(-1);
      // Null follows the global setting, which removes the worktree.
      if (removeWorktreeOnClose === false) {
        expect(cleanupCalls).toEqual([]);
      } else {
        expect(cleanupCalls).toContainEqual({
          type: "deleteLocalBranch",
          repoPath: "/repo",
          branch: "odt/task-1",
          force: false,
        });
        const removeIndex = calls.findIndex((call) =>
          JSON.stringify(call).includes('"type":"removeWorktree"'),
        );
        expect(releaseIndex).toBeLessThan(removeIndex);
      }
    });
  }
  test.each(["detached checkout", "Keep Worktree with unreadable HEAD", "automatic sync"] as const)(
    "protects task resources until handoff settlement, then stops the saved destination on %s",
    async (scenario) => {
      const detached = scenario === "detached checkout";
      const unreadableHead = scenario === "Keep Worktree with unreadable HEAD";
      const sync = scenario === "automatic sync";
      const ref = { workspaceId: "repo", taskId: "task-1" };
      const repoPath = "/repo";
      const worktreePath = "/worktrees/repo/task-1";
      const merged = {
        ...pullRequest(),
        number: 42,
        url: "https://github.com/openai/openducktor/pull/42",
      };
      let linked: ReturnType<typeof task>["pullRequest"] = sync
        ? { ...merged, state: "open", mergedAt: undefined }
        : merged;
      const { taskWorkflows, fields, role } = syncWorkflows["a workflow without merge events"];
      let current = task(fields);
      const source = createAgentSessionRecord({ role, workingDirectory: worktreePath });
      const destination = createAgentSessionRecord({
        role,
        workingDirectory: worktreePath,
        runtimeKind: "codex",
        externalSessionId: "destination",
      });
      const sessions = [source];
      const settingsConfig = createBuildSettingsConfig();
      const filesystem = createExistingPathsFilesystemTestDouble(new Set([repoPath, worktreePath]));
      const cleanup: string[] = [];
      let unresolved = true;
      const gitPort = createDirectMergeGitPort({
        calls: [],
        currentBranches: {
          [worktreePath]: detached ? { detached: true } : { name: "odt/task-1", detached: false },
        },
        branches: {
          [repoPath]: [
            { name: "main", isCurrent: true, isRemote: false },
            { name: "odt/task-1", isCurrent: false, isRemote: false },
          ],
        },
        ancestorResults: { "/repo|odt/task-1|main": true },
      });
      const service = createGithubTaskService({
        taskWorkflows,
        gitPort: extendGitPort(gitPort, {
          getCurrentBranch: (path) =>
            unreadableHead && !unresolved
              ? Effect.fail(
                  new HostOperationError({
                    operation: "git.currentBranch",
                    message: "Cannot read the task worktree HEAD.",
                  }),
                )
              : gitPort.getCurrentBranch(path),
          removeWorktree: () =>
            Effect.sync(() => {
              cleanup.push("remove worktree");
            }),
          deleteLocalBranch: () =>
            Effect.sync(() => {
              cleanup.push("delete branch");
            }),
        }),
        settingsConfig,
        filesystem,
        systemCommands: createPullRequestSyncSystemCommands({
          calls: [],
          payload: mergedPullRequestPayload,
        }),
        taskActivityGuard: serviceOnTestRunner(
          createRuntimeTaskActivityGuard({
            hasUnresolvedTaskHandoff: ({ workspaceId, taskId }) =>
              unresolved && workspaceId === ref.workspaceId && taskId === ref.taskId,
            readSessionRootRefs: () => Effect.succeed([]),
            sessionService: {
              list: () => Effect.succeed([]),
              releaseSession: () => Effect.void,
              stopSession: () => Effect.void,
            },
            runtimeRegistry: createRuntimeRegistryPort({
              probeSessionStatus: ({ externalSessionId }) =>
                Effect.succeed({
                  supported: true,
                  hasLiveSession: externalSessionId === destination.externalSessionId,
                }),
              stopSession: ({ runtimeKind, externalSessionId }) =>
                Effect.sync(() => {
                  cleanup.push(`stop ${runtimeKind} ${externalSessionId}`);
                }),
            }),
          }),
        ),
        taskStore: {
          getTask: () => Effect.succeed(current),
          getTaskMetadata: () =>
            Effect.succeed({
              artifacts: {},
              agentSessions: sessions,
              pullRequest: linked,
            }),
          listPullRequestSyncCandidates: () =>
            Effect.succeed(
              linked
                ? [
                    {
                      id: ref.taskId,
                      status: current.status,
                      pullRequest: linked,
                      runnerId: TEST_RUNNER_ID,
                      pendingRunnerId: null,
                      removeWorktreeOnClose: current.removeWorktreeOnClose,
                    },
                  ]
                : [],
            ),
          setPullRequest: ({ pullRequest }) =>
            Effect.sync(() => {
              linked = pullRequest ?? undefined;
              return true;
            }),
          transitionTask: ({ status }) =>
            Effect.sync(() => {
              cleanup.push("close task");
              current = { ...current, status };
              return current;
            }),
        },
        terminalService: {
          acquireTaskCleanup: () =>
            Effect.sync(() => {
              cleanup.push("close terminals");
              return { closedTerminalIds: [] };
            }),
        },
        taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
        worktreeOwners: noWorktreeOwners,
        worktreeFiles: createBuildStartWorktreeFiles([]),
      });
      const run = () =>
        sync
          ? Effect.runPromise(
              runTaskPullRequestSync(service, ref).pipe(
                Effect.flatMap(({ autoCloseFailures: [blocked] }) =>
                  blocked ? Effect.fail(blocked.failure) : Effect.void,
                ),
              ),
            )
          : Effect.runPromise(
              service.linkMergedPullRequest({
                ...ref,
                removeWorktree: detached,
                pullRequest: merged,
              }),
            );

      await expect(run()).rejects.toThrow("Use Check delivery");
      expect(current.status).toBe(fields.status);
      expect(cleanup).toEqual([]);

      sessions.push(destination);
      unresolved = false;
      await run();
      expect(current.status).toBe("closed");
      expect(cleanup).toContain("close terminals");
      expect(cleanup.filter((step) => step !== "close terminals")).toEqual([
        "stop codex destination",
        ...(sync ? ["remove worktree", "delete branch"] : []),
        "close task",
      ]);
    },
  );

  test("closes the other merged tasks when one merged task cannot close", async () => {
    const calls: unknown[] = [];
    const taskIds = ["task-1", "task-2"];
    // Only task-1 has a session worktree, and a saved chat works there.
    const buildSession = createAgentSessionRecord({ workingDirectory: "/worktrees/repo/task-1" });
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates: () =>
        Effect.succeed(
          taskIds.map((id) => ({
            id,
            status: "human_review",
            pullRequest: linkedPullRequest,
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            removeWorktreeOnClose: null,
          })),
        ),
      listTasks: () =>
        Effect.succeed(
          taskIds.map((id) => task({ id, status: "human_review", pullRequest: linkedPullRequest })),
        ),
      getTaskMetadata: (input) =>
        Effect.succeed({
          artifacts: {},
          agentSessions: input.taskId === "task-1" ? [buildSession] : [],
        }),
      setPullRequest: () => Effect.succeed(true),
      transitionTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "transition", taskId: input.taskId });
          return task({ id: input.taskId, status: input.status });
        }),
    };
    const service = createGithubTaskService({
      gitPort: createDirectMergeGitPort({
        calls,
        currentBranches: { "/worktrees/repo/task-1": { name: "odt/task-1", detached: false } },
        branches: { "/repo": [{ name: "main", isCurrent: true, isRemote: false }] },
      }),
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(
        new Set(["/repo", "/worktrees/repo/task-1"]),
      ),
      systemCommands: createPullRequestSyncSystemCommands({
        calls,
        payload: mergedPullRequestPayload,
      }),
      taskActivityGuard: createReleasingActivityGuard(calls),
      taskStore,
      taskWorktreeService: {
        getTaskWorktree: ({ taskId }) =>
          Effect.succeed(
            taskId === "task-1" ? { workingDirectory: "/worktrees/repo/task-1" } : null,
          ),
      },
      worktreeOwners: {
        readOwners: () =>
          Effect.succeed({
            owners: {
              checkoutWorkspaces: [],
              tasks: [],
              chats: [{ workspaceId: "repo", sessionId: "chat-1", title: "Hi" }],
              historyChats: [],
            },
            historyReadErrors: [],
          }),
      },
      worktreeFiles: createBuildStartWorktreeFiles(calls),
    });

    const { autoCloseFailures } = await Effect.runPromise(
      runTaskPullRequestSync(service, { workspaceId: "repo" }),
    );
    expect(autoCloseFailures).toMatchObject([
      {
        taskId: "task-1",
        failure: {
          message: expect.stringContaining("Cannot close task task-1 because others still need"),
        },
      },
    ]);
    expect(calls).toContainEqual({ type: "transition", taskId: "task-2" });
    expect(calls).not.toContainEqual({ type: "transition", taskId: "task-1" });
  });

  test("syncs linked pull request metadata without a matching local remote", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates() {
        return Effect.sync(() => {
          return [
            {
              id: "task-1",
              status: "human_review",
              pullRequest: linkedPullRequest,
              runnerId: TEST_RUNNER_ID,
              pendingRunnerId: null,
              removeWorktreeOnClose: null,
            },
          ];
        });
      },
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    await expect(
      Effect.runPromise(
        runTaskPullRequestSync(
          createGithubTaskService(
            {
              systemCommands: createPullRequestSyncSystemCommands({
                calls,
                payload: githubPullResponsePayload({
                  number: 42,
                  state: "open",
                  updatedAt: "2026-05-10T10:00:00.000Z",
                }),
              }),
              taskStore,
            },
            [],
          ),
          { workspaceId: "repo" },
        ),
      ),
    ).resolves.toEqual({ changedTaskIds: ["task-1"], autoCloseFailures: [] });
    expect(calls).toContainEqual({
      type: "setPullRequest",
      input: {
        workspaceId: "repo",
        taskId: "task-1",
        pullRequest: expect.objectContaining({
          number: 42,
          state: "open",
          updatedAt: "2026-05-10T10:00:00.000Z",
        }),
      },
    });
  });
  test("does not rewrite a pull request when only the provider date format differs", async () => {
    const setPullRequestCalls: unknown[] = [];
    const storedPullRequest = {
      providerId: "github" as const,
      number: 42,
      url: "https://github.com/openai/openducktor/pull/42",
      state: "open" as const,
      createdAt: "2011-01-26T19:01:12.000Z",
      updatedAt: "2011-01-26T19:01:12.000Z",
      lastSyncedAt: "2011-01-26T19:05:00.000Z",
    };
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates: () =>
        Effect.succeed([
          {
            id: "task-1",
            status: "human_review",
            pullRequest: storedPullRequest,
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            removeWorktreeOnClose: null,
          },
        ]),
      setPullRequest: (input) =>
        Effect.sync(() => {
          setPullRequestCalls.push(input);
          return true;
        }),
    };
    const service = createGithubTaskService({
      systemCommands: createPullRequestSyncSystemCommands({
        calls: [],
        payload: JSON.stringify({
          number: 42,
          html_url: "https://github.com/openai/openducktor/pull/42",
          draft: false,
          state: "open",
          created_at: "2011-01-26T19:01:12Z",
          updated_at: "2011-01-26T19:01:12Z",
          merged_at: null,
          closed_at: null,
          head: { ref: "odt/task-1" },
          base: { ref: "main" },
        }),
      }),
      taskStore,
    });

    await expect(
      Effect.runPromise(runTaskPullRequestSync(service, { workspaceId: "repo" })),
    ).resolves.toEqual({ changedTaskIds: [], autoCloseFailures: [] });
    expect(setPullRequestCalls).toEqual([]);
  });
  test("reports deduplicated changed task ids when a later pull request write fails", async () => {
    const mutationFailure = new HostOperationError({
      operation: "task-store.set-pull-request",
      message: "second write failed",
    });
    let writes = 0;
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates: () =>
        Effect.succeed([
          {
            id: "task-1",
            status: "human_review",
            pullRequest: linkedPullRequest,
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            removeWorktreeOnClose: null,
          },
          {
            id: "task-2",
            status: "human_review",
            pullRequest: linkedPullRequest,
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            removeWorktreeOnClose: null,
          },
        ]),
      setPullRequest: () => {
        writes += 1;
        return writes === 1 ? Effect.succeed(true) : Effect.fail(mutationFailure);
      },
    };
    const service = createGithubTaskService({
      systemCommands: createPullRequestSyncSystemCommands({
        calls: [],
        payload: githubPullResponsePayload({
          number: 42,
          state: "open",
          updatedAt: "2026-05-10T10:00:00.000Z",
        }),
      }),
      taskStore,
    });

    expect(
      await Effect.runPromise(runTaskPullRequestSync(service, { workspaceId: "repo" })),
    ).toEqual({
      changedTaskIds: ["task-1"],
      autoCloseFailures: [],
      deferredTaskIds: ["task-2"],
      runnerFailures: [mutationFailure],
    });
  });
  test("preserves a pre-write pull request sync failure without partial progress", async () => {
    const mutationFailure = new HostOperationError({
      operation: "task-store.set-pull-request",
      message: "first write failed",
    });
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates: () =>
        Effect.succeed([
          {
            id: "task-1",
            status: "human_review",
            pullRequest: linkedPullRequest,
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            removeWorktreeOnClose: null,
          },
        ]),
      setPullRequest: () => Effect.fail(mutationFailure),
    };
    const service = createGithubTaskService({
      systemCommands: createPullRequestSyncSystemCommands({
        calls: [],
        payload: githubPullResponsePayload({
          number: 42,
          state: "open",
          updatedAt: "2026-05-10T10:00:00.000Z",
        }),
      }),
      taskStore,
    });

    expect(
      await Effect.runPromise(runTaskPullRequestSync(service, { workspaceId: "repo" })),
    ).toEqual({
      changedTaskIds: [],
      autoCloseFailures: [],
      deferredTaskIds: ["task-1"],
      runnerFailures: [mutationFailure],
    });
  });
  test.each(["fails validation", "is already closed"] as const)(
    "retains merged pull request progress when task closure %s",
    async (closure) => {
      const mutationFailure = new HostOperationError({
        operation: "task-store.list-tasks",
        message: "closure validation failed",
      });
      const taskStore: TaskStorePort = {
        listPullRequestSyncCandidates: () =>
          Effect.succeed([
            {
              id: "task-1",
              status: "human_review",
              pullRequest: linkedPullRequest,
              runnerId: TEST_RUNNER_ID,
              pendingRunnerId: null,
              removeWorktreeOnClose: null,
            },
          ]),
        setPullRequest: () => Effect.succeed(true),
        getTaskMetadata: () => Effect.succeed({ artifacts: {}, agentSessions: [] }),
        listTasks: () =>
          closure === "fails validation"
            ? Effect.fail(mutationFailure)
            : Effect.succeed([task({ status: "closed" })]),
        transitionTask: () => Effect.die(new Error("must not close the task again")),
      };
      const service = createGithubTaskService({
        gitPort: createDirectMergeGitPort({ calls: [] }),
        settingsConfig: createBuildSettingsConfig(),
        filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
        systemCommands: createPullRequestSyncSystemCommands({
          calls: [],
          payload: mergedPullRequestPayload,
        }),
        taskStore,
        terminalService: {
          acquireTaskCleanup: () => Effect.die(new Error("must not repeat task cleanup")),
        },
        taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      });

      const result = await Effect.runPromise(
        Effect.result(runTaskPullRequestSync(service, { workspaceId: "repo" })),
      );
      if (closure === "fails validation") {
        // The sync keeps the merged pull request and reports the close failure of the task.
        expect(result).toMatchObject({
          _tag: "Success",
          success: {
            changedTaskIds: ["task-1"],
            autoCloseFailures: [{ taskId: "task-1", failure: mutationFailure }],
          },
        });
      } else {
        expect(result).toMatchObject({
          _tag: "Success",
          success: { changedTaskIds: ["task-1"], autoCloseFailures: [] },
        });
      }
    },
  );
  test.each([
    ["has its worktree", true],
    ["has no worktree", false],
  ] as const)(
    "a broken shared settings file and a merged task that %s",
    async (_name, hasWorktree) => {
      const recorded: string[] = [];
      const service = createGithubTaskService({
        gitPort: createDirectMergeGitPort({
          calls: [],
          currentBranches: { "/worktrees/repo/task-1": { name: "odt/task-1", detached: false } },
        }),
        settingsConfig: createBuildSettingsConfig(),
        filesystem: createExistingPathsFilesystemTestDouble(
          new Set(hasWorktree ? ["/repo", "/worktrees/repo/task-1"] : ["/repo"]),
        ),
        systemCommands: createPullRequestSyncSystemCommands({
          calls: [],
          payload: mergedPullRequestPayload,
        }),
        taskStore: {
          listPullRequestSyncCandidates: () =>
            Effect.succeed([
              {
                id: "task-1",
                status: "human_review",
                pullRequest: linkedPullRequest,
                runnerId: TEST_RUNNER_ID,
                pendingRunnerId: null,
                removeWorktreeOnClose: true,
              },
            ]),
          getTaskMetadata: () => Effect.succeed({ artifacts: {}, agentSessions: [] }),
          listTasks: () => Effect.succeed([task({ status: "closed" })]),
          setPullRequest: (input) =>
            Effect.sync(() => {
              recorded.push(input.taskId);
              return true;
            }),
        },
        terminalService: {
          acquireTaskCleanup: () => Effect.die(new Error("must not stop terminals")),
        },
        taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        workspaceSettingsService: {
          ...githubWorkspaceSettings,
          readRepoSettings: (workspace) =>
            githubWorkspaceSettings
              .readRepoSettings(workspace)
              .pipe(Effect.map((read) => blockSharedSettings(read, [...SHARED_SETTING_NAMES]))),
        },
      });
      const result = await Effect.runPromise(
        runTaskPullRequestSync(service, { workspaceId: "repo" }),
      );
      // Only a close that removes a worktree runs the shared cleanup commands.
      if (hasWorktree) {
        expect(result).toMatchObject({
          changedTaskIds: [],
          autoCloseFailures: [
            {
              taskId: "task-1",
              failure: expect.objectContaining({
                message: expect.stringContaining(".openducktor.json is not valid JSON."),
              }),
            },
          ],
        });
        expect(recorded).toEqual([]);
      } else {
        expect(result).toMatchObject({
          changedTaskIds: ["task-1"],
          autoCloseFailures: [],
        });
        expect(recorded).toEqual(["task-1"]);
      }
    },
  );
  test("propagates a missing GitHub CLI during pull request sync", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      listPullRequestSyncCandidates() {
        return Effect.succeed([
          {
            id: "task-1",
            status: "human_review",
            runnerId: TEST_RUNNER_ID,
            pendingRunnerId: null,
            pullRequest: linkedPullRequest,
            removeWorktreeOnClose: null,
          },
        ]);
      },
    };
    await expect(
      Effect.runPromise(
        syncTasks(
          createGithubTaskService({
            systemCommands: createPullRequestSyncSystemCommands({
              calls,
              available: false,
              payload: githubPullResponsePayload({ number: 42 }),
            }),
            taskStore,
          }),
          { workspaceId: "repo" },
        ),
      ),
    ).rejects.toThrow(/GitHub CLI/i);
    expect(calls).toMatchObject([{ type: "resolveCommand", command: "gh" }]);
  });
  test("unlinks a pull request from the current task record in open", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      getTask: (input) =>
        Effect.sync(() => {
          calls.push({ type: "get", input });
          return task({ status: "open", pullRequest: pullRequest() });
        }),
      getTaskMetadata: () => Effect.die(new Error("Unlink must not read unrelated metadata.")),
      setPullRequest: (input) =>
        Effect.sync(() => {
          calls.push({ type: "setPullRequest", input });
          return true;
        }),
    };
    const input = { workspaceId: "repo", taskId: "task-1" };
    expect(await Effect.runPromise(createTaskService({ taskStore }).unlinkPullRequest(input))).toBe(
      true,
    );
    expect(calls).toEqual([
      { type: "get", input },
      { type: "setPullRequest", input: { ...input, pullRequest: null } },
    ]);
  });
  test("rejects pull request unlink of a closed task", async () => {
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "closed" })),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).unlinkPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
        }),
      ),
    ).rejects.toThrow(
      "Task task-1 is closed, so its pull request cannot change. Manage pull requests only for a task that is not closed.",
    );
  });
  test("rejects pull request unlink when no linked pull request exists", async () => {
    const taskStore: TaskStorePort = {
      getTask: () => Effect.succeed(task({ status: "in_progress" })),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
    };
    await expect(
      Effect.runPromise(
        createTaskService({ taskStore }).unlinkPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
        }),
      ),
    ).rejects.toThrow("Task task-1 does not have a linked pull request.");
  });
  test.each([
    {
      workflow: "Spec, Plan, Build",
      taskWorkflows: builtinTaskWorkflows,
      current: task({ status: "in_progress" }),
      role: "build",
    },
    {
      workflow: "a workflow without merge events",
      taskWorkflows: reviewTaskWorkflows,
      current: task({
        status: "approval",
        issueType: "feature",
        workflow: reviewWorkflow.reference,
        artifactSummary: reviewWorkflow.emptyArtifactSummary(),
      }),
      role: "writer",
    },
  ])(
    "links a merged pull request, closes the task of $workflow, and cleans task state",
    async ({ taskWorkflows, current, role }) => {
      const calls: unknown[] = [];
      const closedTask = { ...current, status: "closed" };
      const buildSession = createAgentSessionRecord({
        role,
        workingDirectory: "/worktrees/repo/task-1",
      });
      const taskStore: TaskStorePort = {
        listTasks: (input) =>
          Effect.sync(() => {
            calls.push({ type: "list", input });
            return [current];
          }),
        getTaskMetadata: (input) =>
          Effect.sync(() => {
            calls.push({ type: "metadata", input });
            return {
              artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
              agentSessions: [buildSession],
            };
          }),
        setPullRequest: (input) =>
          Effect.sync(() => {
            calls.push({ type: "setPullRequest", input });
            return true;
          }),
        transitionTask: (input) =>
          Effect.sync(() => {
            calls.push({ type: "transition", input });
            return closedTask;
          }),
      };
      const service = createTaskService({
        taskWorkflows,
        gitPort: createDirectMergeGitPort({
          calls,
          currentBranches: {
            "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
          },
          branches: {
            "/repo": [
              { name: "main", isCurrent: true, isRemote: false },
              { name: "odt/task-1", isCurrent: false, isRemote: false },
            ],
          },
          ancestorResults: { "/repo|odt/task-1|main": true },
        }),
        settingsConfig: createBuildSettingsConfig(),
        filesystem: createExistingPathsFilesystemTestDouble(
          new Set(["/repo", "/worktrees/repo/task-1"]),
        ),
        taskActivityGuard: createReleasingActivityGuard(calls),
        taskStore,
        taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        worktreeOwners: noWorktreeOwners,
        worktreeFiles: createBuildStartWorktreeFiles(calls),
        workspaceSettingsService: createBuildWorkspaceSettingsService({
          workspaceId: "repo",
          repoPath: "/repo",
          hooks: { beforeWorktreeRemoval: [] },
        }),
      });
      await expect(
        Effect.runPromise(
          service.linkMergedPullRequest({
            workspaceId: "repo",
            taskId: "task-1",
            removeWorktree: true,
            pullRequest: pullRequest(),
          }),
        ),
      ).resolves.toMatchObject({ id: "task-1", status: "closed" });
      expect(calls).toMatchObject([
        { type: "list", input: { workspaceId: "repo" } },
        { type: "metadata", input: { workspaceId: "repo", taskId: "task-1" } },
        { type: "currentBranch", workingDir: "/worktrees/repo/task-1" },
        {
          type: "setPullRequest",
          input: {
            workspaceId: "repo",
            taskId: "task-1",
            pullRequest: pullRequest(),
          },
        },
        { type: "metadata", input: { workspaceId: "repo", taskId: "task-1" } },
        // The confirmed close removes the same targets as a manual close.
        { type: "listBranches", workingDir: "/repo" },
        { type: "metadata", input: { workspaceId: "repo", taskId: "task-1" } },
        { type: "releaseSessions", sessionIds: [buildSession.externalSessionId] },
        {
          type: "removeWorktree",
          repoPath: "/repo",
          worktreePath: "/worktrees/repo/task-1",
          force: true,
        },
        { type: "removePathIfPresent", path: "/worktrees/repo/task-1" },
        { type: "deleteLocalBranch", repoPath: "/repo", branch: "odt/task-1", force: true },
        { type: "list", input: { workspaceId: "repo" } },
        {
          type: "transition",
          input: {
            workspaceId: "repo",
            taskId: "task-1",
            status: "closed",
            cause: {},
          },
        },
      ]);
    },
  );
  test("reports merged pull request closure failures as partial progress", async () => {
    const failure = new HostOperationError({
      operation: "task-store.transition-task",
      message: "closure failed",
    });
    let pullRequestWritten = false;
    const taskStore: TaskStorePort = {
      listTasks: () => Effect.succeed([task({ status: "human_review" })]),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
      setPullRequest: () =>
        Effect.sync(() => {
          pullRequestWritten = true;
          return true;
        }),
      transitionTask: () => Effect.fail(failure),
    };
    const service = createTaskServiceWithMutationProgress({
      gitPort: createDirectMergeGitPort({
        calls: [],
        currentBranches: { "/worktrees/repo/task-1": { name: "odt/task-1", detached: false } },
        branches: {
          "/repo": [
            { name: "main", isCurrent: true, isRemote: false },
            { name: "odt/task-1", isCurrent: false, isRemote: false },
          ],
        },
        ancestorResults: { "/repo|odt/task-1|main": true },
      }),
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(
        new Set(["/repo", "/worktrees/repo/task-1"]),
      ),
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      worktreeOwners: noWorktreeOwners,
      worktreeFiles: createBuildStartWorktreeFiles([]),
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
      }),
    });

    const result = await Effect.runPromise(
      service
        .linkMergedPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: true,
          pullRequest: pullRequest(),
        })
        .pipe(Effect.flip),
    );

    if (!(result instanceof TaskMutationProgressFailure)) {
      throw new Error("Expected a TaskMutationProgressFailure");
    }
    expect(pullRequestWritten).toBe(true);
    expect(result.operation).toBe("link-merged-pull-request");
    expect(result.changes).toEqual({ taskIds: ["task-1"], removedTaskIds: [] });
    expect(result.failure).toBe(failure);
  });
  test.each([
    ["retry with missing checkout", null, true, true, false],
    ["retry that requests removal", "/worktrees/repo/task-1", true, true, false],
    ["tracked retry that requests removal", "/worktrees/repo/task-1", true, true, true],
    ["new link that keeps the checkout", "/worktrees/repo/task-1", false, false, false],
  ] as const)(
    "preserves branch inspection outcomes for %s",
    async (_scenario, worktreePath, alreadyLinked, removeWorktree, tracked) => {
      const saved = pullRequest();
      const failure = new HostOperationError({
        operation: "git.currentBranch",
        message: "Cannot read Git output that requires a task branch name.",
      });
      const writes: unknown[] = [];
      const current = task({ status: "human_review" });
      const service = createTaskService({
        gitPort: extendGitPort(createDirectMergeGitPort({ calls: [] }), {
          getCurrentBranch: () => Effect.fail(failure),
        }),
        settingsConfig: createBuildSettingsConfig(),
        filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
        taskStore: {
          listTasks: () => Effect.succeed([current]),
          getTaskMetadata: () =>
            Effect.succeed({
              artifacts: {},
              agentSessions: [],
              pullRequest: alreadyLinked ? saved : undefined,
            }),
          setPullRequest: (input) =>
            Effect.sync(() => {
              writes.push(input.pullRequest);
              return true;
            }),
          transitionTask: () => Effect.succeed({ ...current, status: "closed" }),
        },
        taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
        workspaceSettingsService: createBuildWorkspaceSettingsService({
          workspaceId: "repo",
          repoPath: "/repo",
          hooks: { beforeWorktreeRemoval: [] },
        }),
      });
      const workspace = { workspaceId: "repo" };
      const progress = createBackgroundOperationProgress(
        {
          workspace,
          target: { kind: "task", taskId: "task-1" },
          operationId: crypto.randomUUID(),
          hostInstanceId: "host",
        },
        () => {},
      );
      const work = service.linkMergedPullRequest({
        ...workspace,
        taskId: "task-1",
        removeWorktree,
        pullRequest: saved,
      });
      const result = await Effect.runPromise(
        Effect.result(
          tracked ? work.pipe(Effect.provideService(CurrentBackgroundOperation, progress)) : work,
        ),
      );

      if (tracked && result._tag === "Failure") {
        const outcome = progress.settle(
          operationFailure("task_pull_request_link_merged", result.failure),
        );
        expect(outcome).toMatchObject({
          phase: "failed",
          failure: { code: BACKGROUND_OPERATION_PR_ALREADY_LINKED },
        });
        expect(outcome.steps.map(({ id }) => id)).not.toContain("pr-link");
      }

      if (worktreePath) {
        expect(result).toMatchObject({ _tag: "Failure", failure });
        expect(writes).toEqual([]);
      } else {
        expect(result).toMatchObject({ _tag: "Success", success: { status: "closed" } });
        expect(writes).toEqual([saved]);
      }
    },
  );
  test("linkMergedPullRequest rejects a closed task without this pull request", async () => {
    const calls: unknown[] = [];
    const taskStore: TaskStorePort = {
      listTasks(input: { workspaceId: string }) {
        calls.push({ type: "list", input });
        return Effect.succeed([task({ status: "closed" })]);
      },
      getTaskMetadata(input: { workspaceId: string; taskId: string }) {
        calls.push({ type: "metadata", input });
        return Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        });
      },
    };
    const service = createTaskService({
      gitPort: createDirectMergeGitPort({ calls }),
      settingsConfig: createBuildSettingsConfig(),
      filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
      taskStore,
      taskWorktreeService: createDirectMergeTaskWorktreeService(null),
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
      }),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        service.linkMergedPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: true,
          pullRequest: pullRequest(),
        }),
      ),
    );

    expect(error).toBeInstanceOf(TaskPolicyError);
    if (!(error instanceof TaskPolicyError)) throw error;
    expect(error.code).toBe("TASK_POLICY_ERROR");
    expect(calls).toMatchObject([
      { type: "list", input: { workspaceId: "repo" } },
      { type: "metadata", input: { workspaceId: "repo", taskId: "task-1" } },
    ]);
  });
  test("rejects pull request link completion for unmerged pull requests", async () => {
    const taskStore: TaskStorePort = {
      listTasks: () => Effect.succeed([task({ status: "human_review" })]),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: { spec: { markdown: "# Spec" }, plan: { markdown: "# Plan" } },
          agentSessions: [],
        }),
    };
    await expect(
      Effect.runPromise(
        createTaskService({
          gitPort: createDirectMergeGitPort({ calls: [] }),
          settingsConfig: createBuildSettingsConfig(),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
          taskStore,
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
          workspaceSettingsService: createBuildWorkspaceSettingsService({
            workspaceId: "repo",
            repoPath: "/repo",
            hooks: { beforeWorktreeRemoval: [] },
          }),
        }).linkMergedPullRequest({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: true,
          pullRequest: { ...pullRequest(), state: "open" },
        }),
      ),
    ).rejects.toThrow("Task task-1 can only link a merged pull request from detection results.");
  });
});
