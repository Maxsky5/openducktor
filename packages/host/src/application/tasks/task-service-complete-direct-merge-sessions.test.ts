import {
  createExistingPathsFilesystemTestDouble,
  noWorktreeOwners,
} from "../../test-support/service-test-doubles";
import { blockSharedSettings } from "../../test-support/repo-settings-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { Deferred, Effect, Fiber } from "effect";
import type { AgentSessionRecord, TaskCard } from "@openducktor/contracts";
import { TerminalServiceError } from "../terminals/terminal-service";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { MachineGitPort } from "../../ports/git-port";
import type { TaskActivityGuardPort } from "../../ports/task-activity-guard-port";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "./worktrees/task-session-lifecycle-coordinator";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createBuildStartWorktreeFiles,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  createTaskService,
  extendGitPort,
  task,
} from "./test-support/task-workflow-harness";
import { SHARED_SETTING_NAMES, type SharedSettingName } from "@openducktor/contracts";
import type { TaskCompletionProgress } from "./task-completion-state";

const input = { workspaceId: "repo", taskId: "task-1", removeWorktree: true };
/**
 * Blocks shared settings, as a broken trusted file does. `true` blocks every setting; a list
 * blocks only those settings, as local overrides of the others do.
 */
const withBrokenSharedSettings = (
  settings: ReturnType<typeof createBuildWorkspaceSettingsService>,
  broken: boolean | readonly SharedSettingName[],
): ReturnType<typeof createBuildWorkspaceSettingsService> =>
  broken === false
    ? settings
    : {
        ...settings,
        readRepoSettings: (workspace) =>
          settings
            .readRepoSettings(workspace)
            .pipe(
              Effect.map((read) =>
                blockSharedSettings(
                  read,
                  broken === true ? [...SHARED_SETTING_NAMES] : [...broken],
                ),
              ),
            ),
      };
const createHarness = ({
  countLiveSessions = () => Effect.succeed({ liveSessionCount: 0 }),
  ensureNoUnresolvedHandoff = () => Effect.void,
  sync = Effect.succeed({ ahead: 0, behind: 0 }),
  cleanup = Effect.void,
  status = "human_review",
  role = "build",
  gitOverrides = {},
  closure = Effect.void,
  brokenSharedSettings = false,
}: {
  countLiveSessions?: TaskActivityGuardPort["countLiveSessions"];
  ensureNoUnresolvedHandoff?: TaskActivityGuardPort["ensureNoUnresolvedHandoff"];
  sync?: ReturnType<MachineGitPort["commitsAheadBehind"]>;
  cleanup?: Effect.Effect<void, TerminalServiceError>;
  status?: TaskCard["status"];
  role?: AgentSessionRecord["role"];
  gitOverrides?: Partial<MachineGitPort>;
  closure?: Effect.Effect<void, TaskStoreError>;
  /** A trusted shared settings file that the host cannot parse. */
  brokenSharedSettings?: boolean | readonly SharedSettingName[];
} = {}) => {
  const calls: unknown[] = [];
  const observations: TaskCompletionProgress[] = [];
  const coordinator = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  let current = task({ status });
  const service = createTaskService({
    taskWorkflows: builtinTaskWorkflows,
    publishCompletion: (observation) =>
      Effect.sync(() => {
        observations.push(observation);
      }),
    taskSessionLifecycleCoordinator: coordinator,
    taskActivityGuard: {
      countLiveSessions,
      ensureNoUnresolvedHandoff,
      // Completion stops nothing: it checked that no session runs. It releases the idle ones.
      cleanupTaskSessions: () => Effect.succeed({ stoppedSessionCount: 0 }),
    },
    terminalService: {
      acquireTaskCleanup: () =>
        Effect.sync(() => calls.push("cleanup")).pipe(
          Effect.andThen(cleanup),
          Effect.as({ closedTerminalIds: [] }),
        ),
    },
    gitPort: extendGitPort(
      createDirectMergeGitPort({
        calls,
        currentBranches: {
          "/repo": { name: "main", detached: false },
        },
      }),
      {
        commitsAheadBehind: () => sync,
        inspectPublication: (target) =>
          sync.pipe(
            Effect.map(({ ahead, behind }) =>
              target.endpoints.map((endpoint) => ({
                destinationIdentity: endpoint.identity,
                oid: ahead === 0 && behind === 0 ? target.sourceOid : null,
              })),
            ),
          ),
        ...gitOverrides,
      },
    ),
    settingsConfig: createBuildSettingsConfig(),
    filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
    taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
    worktreeOwners: noWorktreeOwners,
    worktreeFiles: createBuildStartWorktreeFiles(calls),
    workspaceSettingsService: withBrokenSharedSettings(
      createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
        defaultTargetBranch: { remote: "origin", branch: "main" },
      }),
      brokenSharedSettings,
    ),
    taskStore: {
      listTasks: () => Effect.sync(() => [current]),
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: {},
          agentSessions: [createAgentSessionRecord({ role })],
          directMerge: {
            method: "merge_commit",
            sourceBranch: "odt/task-1",
            targetBranch: { remote: "origin", branch: "main" },
            mergedAt: "2026-09-05T10:00:00Z",
          },
        }),
      transitionTask: ({ status: nextStatus }) =>
        closure.pipe(
          Effect.andThen(
            Effect.sync(() => {
              calls.push(nextStatus);
              current = { ...current, status: nextStatus };
              return current;
            }),
          ),
        ),
    },
  });
  return { service, calls, coordinator, observations };
};

const createSourceBranch = ({
  beforeDelete = Effect.void,
  afterDelete = Effect.void,
}: {
  beforeDelete?: Effect.Effect<void>;
  afterDelete?: Effect.Effect<void>;
} = {}) => {
  const branch = { name: "odt/task-1", oid: "b".repeat(40) };
  let exists = true;
  let restores = 0;
  const gitOverrides: Partial<MachineGitPort> = {
    listBranches: () =>
      Effect.sync(() => (exists ? [{ name: branch.name, isCurrent: false, isRemote: false }] : [])),
    isMergeIncluded: () => Effect.sync(() => exists),
    deleteLocalBranch: (_repo, _name, _force, onDeleting) =>
      Effect.sync(() => onDeleting?.(branch)).pipe(
        Effect.andThen(beforeDelete),
        Effect.andThen(
          Effect.sync(() => {
            exists = false;
          }),
        ),
        Effect.andThen(afterDelete),
      ),
    restoreDeletedBranch: (_repo, receipt) =>
      Effect.sync(() => {
        expect(receipt).toEqual(branch);
        exists = true;
        restores += 1;
      }),
  };
  return { gitOverrides, exists: () => exists, restores: () => restores };
};

describe("direct merge completion session guard", () => {
  test("preserves the checkout and completion state during an unresolved handoff", async () => {
    const source = createSourceBranch();
    const handoffFailure = new HostValidationError({ message: "Use Check delivery" });
    const harness = createHarness({
      gitOverrides: source.gitOverrides,
      ensureNoUnresolvedHandoff: () => Effect.fail(handoffFailure),
    });

    expect(await Effect.runPromise(Effect.flip(harness.service.completeDirectMerge(input)))).toBe(
      handoffFailure,
    );
    expect(source.exists()).toBe(true);
    expect(harness.observations).toEqual([]);
    expect(harness.calls).not.toContain("cleanup");
  });

  test.each(["before deletion", "after deletion"] as const)(
    "a rejected completion cannot change the owner's recovery or observations %s",
    async (boundary) => {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const pause = Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            );
            const source = createSourceBranch(
              boundary === "before deletion" ? { beforeDelete: pause } : { afterDelete: pause },
            );
            const harness = createHarness({
              gitOverrides: source.gitOverrides,
              closure:
                boundary === "before deletion"
                  ? Effect.fail(
                      new HostOperationError({
                        operation: "task.close",
                        message: "Closure failed",
                      }),
                    )
                  : Effect.void,
            });
            const worker = yield* Effect.forkScoped(
              Effect.result(harness.service.completeDirectMerge(input)),
            );
            yield* Deferred.await(entered);
            const observations = structuredClone(harness.observations);
            yield* Effect.gen(function* () {
              const rejected = yield* Effect.result(harness.service.completeDirectMerge(input));
              expect(rejected).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("another lifecycle operation") },
              });
              expect(source.restores()).toBe(0);
              expect(harness.observations).toEqual(observations);
            }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
            const result = yield* Fiber.join(worker);
            if (boundary === "before deletion") {
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("Closure failed") },
              });
              expect(source.exists()).toBe(true);
              expect(source.restores()).toBe(1);
              expect(harness.calls).not.toContain("closed");
            } else {
              expect(result).toMatchObject({ _tag: "Success", success: { status: "closed" } });
              expect(source.exists()).toBe(false);
              expect(source.restores()).toBe(0);
            }
          }),
        ),
      );
    },
  );

  test("restores source evidence after closure failure so restart finishes without another publication", async () => {
    const source = createSourceBranch();
    const first = createHarness({
      gitOverrides: source.gitOverrides,
      closure: Effect.fail(
        new HostOperationError({ operation: "task.close", message: "Closure failed" }),
      ),
    });
    await expect(Effect.runPromise(first.service.completeDirectMerge(input))).rejects.toThrow(
      "Closure failed",
    );
    expect(source.exists()).toBe(true);
    expect(source.restores()).toBe(1);
    const restarted = createHarness({ gitOverrides: source.gitOverrides });
    expect((await Effect.runPromise(restarted.service.completeDirectMerge(input))).status).toBe(
      "closed",
    );
    expect(source.exists()).toBe(false);
    expect(source.restores()).toBe(1);
  });

  test("deletes every related task branch and restores each one after a failed close", async () => {
    const branches = new Map([
      ["odt/task-1", "b".repeat(40)],
      ["odt/task-1-retry", "c".repeat(40)],
    ]);
    const restored: string[] = [];
    const harness = createHarness({
      gitOverrides: {
        listBranches: () =>
          Effect.sync(() =>
            [...branches.keys()].map((name) => ({ name, isCurrent: false, isRemote: false })),
          ),
        isMergeIncluded: () => Effect.succeed(true),
        deleteLocalBranch: (_repo, name, _force, onDeleting) =>
          Effect.sync(() => {
            onDeleting?.({ name, oid: branches.get(name) ?? "" });
            branches.delete(name);
          }),
        restoreDeletedBranch: (_repo, branch) =>
          Effect.sync(() => {
            branches.set(branch.name, branch.oid);
            restored.push(branch.name);
          }),
      },
      closure: Effect.fail(
        new HostOperationError({ operation: "task.close", message: "Closure failed" }),
      ),
    });

    await expect(Effect.runPromise(harness.service.completeDirectMerge(input))).rejects.toThrow(
      "Closure failed",
    );
    // The confirmation lists every related branch, so the close deletes each one.
    expect(restored.sort()).toEqual(["odt/task-1", "odt/task-1-retry"]);
    expect([...branches.keys()].sort()).toEqual(["odt/task-1", "odt/task-1-retry"]);
  });

  test("settles a committed closure during shutdown without restoring a deleted branch", async () => {
    const source = createSourceBranch();
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const harness = createHarness({
      gitOverrides: source.gitOverrides,
      closure: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
    });
    const worker = Effect.runFork(harness.service.completeDirectMerge(input));
    await Effect.runPromise(Deferred.await(entered));
    const interrupted = Effect.runPromise(Fiber.interrupt(worker));
    Effect.runSync(Deferred.succeed(release, undefined));
    await interrupted;
    expect(harness.calls).toContain("closed");
    expect(source.exists()).toBe(false);
    expect(source.restores()).toBe(0);
    expect((await Effect.runPromise(harness.service.completeDirectMerge(input))).status).toBe(
      "closed",
    );
    expect(source.restores()).toBe(0);
  });

  test.each(["build", "qa", "spec", "planner"] as const)(
    "rejects a running %s session before cleanup",
    async (role) => {
      const { service, calls } = createHarness({
        role,
        countLiveSessions: ({ taskSessions }) => {
          expect(taskSessions[0]?.sessions[0]?.role).toBe(role);
          return Effect.succeed({ liveSessionCount: 1 });
        },
      });
      await expect(Effect.runPromise(service.completeDirectMerge(input))).rejects.toThrow(
        "Stop all running sessions",
      );
      expect(calls).not.toContain("cleanup");
      expect(calls).not.toContain("closed");
    },
  );

  test("propagates session check errors", async () => {
    const { service, calls } = createHarness({
      countLiveSessions: () =>
        Effect.fail(
          new HostOperationError({
            operation: "test.sessions",
            message: "Session state unavailable",
          }),
        ),
    });
    await expect(Effect.runPromise(service.completeDirectMerge(input))).rejects.toThrow(
      "Session state unavailable",
    );
    expect(calls).not.toContain("cleanup");
    expect(calls).not.toContain("closed");
  });

  test.each(["human_review", "blocked", "closed"] as const)(
    "completes according to the persisted %s status",
    async (status) => {
      const { service, calls } = createHarness({ status });
      const result = await Effect.runPromise(Effect.result(service.completeDirectMerge(input)));
      expect(result._tag).toBe("Success");
      // The publication closes a task in any state, and a closed task stays closed.
      expect(calls.filter((call) => call === "closed")).toHaveLength(status === "closed" ? 0 : 1);
      expect(calls.includes("cleanup")).toBe(status !== "closed");
    },
  );

  test("a broken shared settings file stops completion before it publishes the merge", async () => {
    const { service, calls, observations } = createHarness({ brokenSharedSettings: true });
    await expect(Effect.runPromise(service.completeDirectMerge(input))).rejects.toThrow(
      ".openducktor.json is not valid JSON.",
    );
    expect(observations.map(({ phase }) => phase)).not.toContain("publishing");
    expect(calls).not.toContain("cleanup");
    expect(calls).not.toContain("closed");
  });

  test("completion uses the recorded merge target, not the repository default", async () => {
    const { service, calls } = createHarness({ brokenSharedSettings: ["defaultTargetBranch"] });
    await Effect.runPromise(service.completeDirectMerge(input));
    expect(calls).toContain("closed");
  });

  test("does not close after cleanup failure and releases the guard", async () => {
    const { service, calls, coordinator } = createHarness({
      cleanup: Effect.fail(
        new TerminalServiceError({
          code: "close_failed",
          operation: "close_by_task",
          message: "Cleanup failed",
        }),
      ),
    });
    await expect(Effect.runPromise(service.completeDirectMerge(input))).rejects.toThrow(
      "Cleanup failed",
    );
    expect(calls).not.toContain("closed");
    await Effect.runPromise(
      Effect.scoped(coordinator.acquireLifecycle("repo", ["task-1"], "start session")),
    );
  });

  test("excludes session start and blocker writes during Git checks", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const { service, coordinator } = createHarness({
            sync: Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ ahead: 0, behind: 0 }),
            ),
          });
          const completion = yield* Effect.forkScoped(service.completeDirectMerge(input));
          yield* Deferred.await(entered);
          const start = yield* Effect.result(
            Effect.scoped(coordinator.acquireLifecycle("repo", ["task-1"], "start session")),
          );
          const block = yield* Effect.result(
            service.applyAgentEvent({ ...input, eventId: "build-blocked" }),
          );
          expect(start._tag).toBe("Failure");
          expect(block._tag).toBe("Failure");
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(completion)).status).toBe("closed");
          yield* coordinator.acquireLifecycle("repo", ["task-1"], "start session");
        }),
      ),
    );
  });
});
