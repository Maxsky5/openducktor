import { assignedTaskPlacement } from "../../../test-support/task-placement-test-double";
import { createExistingPathsFilesystemTestDouble } from "../../../test-support/service-test-doubles";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { createTestRunnerPorts } from "../../../test-support/test-runner-ports";
import { admitProcessStarts } from "../../../test-support/runner-link-stubs";
import {
  createCommandPtyTestDouble,
  createRunnerWorkspaceToolsTestDouble,
} from "../../../test-support/runner-machine-test-ports";
import { makePty } from "../../terminals/test-support/terminal-service-harness";
import type { TerminalPtyPort } from "../../../ports/terminal-pty-port";
import { disabledNamingService } from "../../../test-support/naming-test-doubles";
import { describe, expect, onTestFinished, test } from "bun:test";
import type { GitCurrentBranch, RepoActions } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { z } from "zod";
import type { MachineGitPort } from "../../../ports/git-port";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createTaskStoreTestDouble } from "../../../test-support/task-store-test-double";
import {
  createBuildSettingsConfig,
  createBuildStartGitPort,
  createBuildStartRuntimeRegistry,
  createBuildStartWorktreeFiles,
  createBuildWorkspaceSettingsService,
  createRuntimeDefinitionsService,
  task,
} from "../test-support/task-workflow-harness";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "./task-session-lifecycle-coordinator";
import { createTaskPlacement } from "./task-placement";
import { createTaskSessionStartPreparationService } from "./task-session-start-preparation-service";
import { BUILTIN_TASK_ASSIGNMENT } from "../task-workflows";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createOperationGuard } from "../../../infrastructure/local-ipc/operation-guard";
import { createAgentSessionRecord } from "../../../ports/task-store-port-contract.test-support";
import { serviceOnTestRunner } from "../../../test-support/test-runner";

const worktreePath = "/worktrees/repo/task-1";

const createService = (gitOverrides: Partial<MachineGitPort>) => {
  const calls: unknown[] = [];
  const gitPort: MachineGitPort = {
    ...createBuildStartGitPort({ calls }),
    createWorktree: () => Effect.die(new Error("must keep the existing worktree")),
    removeWorktree: () => Effect.die(new Error("must keep the existing worktree")),
    deleteLocalBranch: () => Effect.die(new Error("must keep the existing branch")),
    configureBranchUpstream: () => Effect.die(new Error("must keep the existing branch")),
    ...gitOverrides,
  };
  const settingsConfig = createBuildSettingsConfig();
  return serviceOnTestRunner(
    createTaskSessionStartPreparationService({
      placement: assignedTaskPlacement,
      naming: disabledNamingService,
      taskWorkflows: builtinTaskWorkflows,
      taskStore: createTaskStoreTestDouble({
        getTask: () => Effect.succeed(task({ status: "human_review" })),
      }),
      gitPort,
      settingsConfig,
      worktreeStart: createTestRunnerPorts({
        git: gitPort,
        filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", worktreePath])),
        worktreeFiles: createBuildStartWorktreeFiles(calls),
        paths: settingsConfig,
      }).worktreeStart,
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
      }),
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      runtimeRegistry: createBuildStartRuntimeRegistry(calls),
      taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
    }),
  );
};

const branches: GitCurrentBranch[] = [
  { name: "feature/facebook-login", detached: false },
  { detached: true },
];

describe("task session preparation in an existing worktree", () => {
  test.each(
    (["spec", "planner", "build", "qa"] as const).flatMap((role) =>
      branches.map((branch) => ({ role, branch })),
    ),
  )("uses the task directory regardless of its branch: %j", async ({ role, branch }) => {
    const service = createService({ getCurrentBranch: () => Effect.succeed(branch) });
    const prepared = await Effect.runPromise(
      service.prepare({
        workspaceId: "repo",
        taskId: "task-1",
        role,
        runtimeKind: "opencode",
        targetWorkingDirectory: worktreePath,
      }),
    );

    expect(prepared).toMatchObject({ workingDirectory: worktreePath, role });
    await Effect.runPromise(
      service.complete(prepared, () => Effect.die(new Error("must keep the task status"))),
    );
    await expect(Effect.runPromise(prepared.rollback())).resolves.toBeUndefined();
  });

  test("rejects a target folder that is not the task worktree", async () => {
    const result = await Effect.runPromise(
      Effect.result(
        createService({}).prepare({
          workspaceId: "repo",
          taskId: "task-1",
          role: "build",
          runtimeKind: "opencode",
          targetWorkingDirectory: "/repo",
        }),
      ),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        field: "targetWorkingDirectory",
        message: `Fresh build sessions must use canonical task worktree ${worktreePath}.`,
      },
    });
  });

  test.each<{
    reason: string;
    gitOverrides: Partial<MachineGitPort>;
    error: string;
  }>([
    {
      reason: "repository root",
      gitOverrides: {
        canonicalizePath: () => Effect.succeed("/repo"),
      },
      error: "Canonical worktree for task task-1 resolves to the repository root.",
    },
    {
      reason: "another repository",
      gitOverrides: {
        readCheckout: (path) =>
          Effect.succeed({
            root: path,
            commonDirectory: path === "/repo" ? "/repo/.git" : "/x/.git",
          }),
      },
      error: `Existing canonical path is not a registered worktree for task task-1: ${worktreePath}`,
    },
    {
      reason: "unregistered worktree",
      gitOverrides: { isRegisteredWorktree: () => Effect.succeed(false) },
      error: `Existing canonical path is not a registered worktree for task task-1: ${worktreePath}`,
    },
    {
      reason: "directory without Git",
      gitOverrides: {
        readCheckout: (path) =>
          Effect.succeed(path === "/repo" ? { root: path, commonDirectory: "/repo/.git" } : null),
      },
      error: `Canonical task worktree path exists but is not a Git worktree: ${worktreePath}`,
    },
  ])("rejects an existing task directory that is $reason", async ({ gitOverrides, error }) => {
    const result = await Effect.runPromise(
      Effect.result(
        createService(gitOverrides).prepare({
          workspaceId: "repo",
          taskId: "task-1",
          role: "qa",
          runtimeKind: "opencode",
        }),
      ),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { operation: "task.session_start.prepare", message: error },
    });
  });
});

const action = (waitBeforeAgentStart: boolean): RepoActions => ({
  items: [
    {
      id: "install",
      icon: "build",
      name: "Install",
      command: "bun install",
      runOnWorktreeCreate: true,
      waitBeforeAgentStart,
    },
  ],
  defaultActionId: "install",
});

/** An action command that records its start in `calls` and exits with `exitCode`. */
const recordedCommand = (calls: unknown[], exitCode = 0) =>
  createCommandPtyTestDouble(({ cwd }) =>
    Effect.sync(() => {
      calls.push({ type: "runWorktreeActions", worktreePath: cwd });
      return exitCode;
    }),
  );

const createNewWorktreeService = (
  calls: unknown[],
  terminalPty: TerminalPtyPort,
  actions = action(true),
  gitOverrides: Partial<MachineGitPort> = {},
  saved: Partial<
    Pick<Parameters<typeof createTaskSessionStartPreparationService>[0], "placement" | "taskStore">
  > = {},
) => {
  // The folders on the runner. Git adds the worktree that it creates.
  const paths = new Set(["/repo"]);
  const git = createBuildStartGitPort({ calls });
  const gitPort: MachineGitPort = {
    ...git,
    createWorktree: (...args) =>
      git.createWorktree(...args).pipe(Effect.tap(() => Effect.sync(() => paths.add(args[1])))),
    ...gitOverrides,
  };
  const settingsConfig = createBuildSettingsConfig();
  return serviceOnTestRunner(
    createTaskSessionStartPreparationService({
      placement: {
        prepare: (input, work) =>
          Effect.sync(() => {
            calls.push({ type: "reserve", ...input });
          }).pipe(Effect.andThen(assignedTaskPlacement.prepare(input, work))),
      },
      naming: disabledNamingService,
      taskWorkflows: builtinTaskWorkflows,
      taskStore: createTaskStoreTestDouble({
        getTask: () => Effect.succeed(task({ status: "ready_for_dev" })),
      }),
      gitPort,
      settingsConfig,
      worktreeStart: createTestRunnerPorts(
        {
          git: gitPort,
          filesystem: {
            ...createExistingPathsFilesystemTestDouble(paths),
            stat: (path) => Effect.succeed({ isDirectory: paths.has(path) }),
            homeDirectory: () => "/home",
          },
          worktreeFiles: createBuildStartWorktreeFiles(calls),
          paths: settingsConfig,
          workspaceTools: createRunnerWorkspaceToolsTestDouble({ terminalPty }),
        },
        admitProcessStarts,
      ).worktreeStart,
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: { beforeWorktreeRemoval: [] },
        worktreeCopyPaths: [".env"],
        actions,
      }),
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      runtimeRegistry: createBuildStartRuntimeRegistry(calls),
      taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
      ...saved,
    }),
  );
};

const buildPreparation = {
  workspaceId: "repo",
  taskId: "task-1",
  role: "build",
  runtimeKind: "opencode",
} as const;

const typedCallSchema = z.object({ type: z.string() });

const callTypes = (calls: unknown[]): Array<string | null> =>
  calls.map((call) => typedCallSchema.safeParse(call).data?.type ?? null);

describe("the runner of a rolled back first launch", () => {
  const setup = async () => {
    const h = await createSqliteTaskStoreHarness({ workspaceId: "repo", repoPath: "/repo" });
    onTestFinished(h.cleanup);
    const { store } = h;
    const { id: taskId } = await Effect.runPromise(
      store.createTask({
        workspaceId: "repo",
        status: "ready_for_dev",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title: "Placement", issueType: "task", priority: 2 },
      }),
    );
    const target = { workspaceId: "repo", taskId, runnerId: TEST_RUNNER_ID };
    const announced: string[] = [];
    const placement = createTaskPlacement({
      store,
      tryGuard: createOperationGuard(h.configDir),
      inspect: () => Effect.die("The runner answered, so nothing needs an inspection."),
      sync: {
        runMutation: (_, work) => work,
        publishTasksUpdated: () => Effect.succeed({ epoch: crypto.randomUUID(), sequence: 1 }),
      },
      notify: () =>
        Effect.sync(() => {
          announced.push(taskId);
        }),
    });
    const calls: unknown[] = [];
    const service = createNewWorktreeService(
      calls,
      recordedCommand(calls),
      action(true),
      {},
      {
        placement,
        taskStore: store,
      },
    );
    const owner = async () => {
      const { runnerId, pendingRunnerId } = await Effect.runPromise(store.getTask(target));
      return { runnerId, pendingRunnerId };
    };
    return { store, target, service, announced, owner };
  };

  test("becomes free when the launch removed the worktree that it created", async () => {
    const { store, target, service, announced, owner } = await setup();
    const prepared = await Effect.runPromise(
      service.prepare({ ...buildPreparation, taskId: target.taskId }),
    );
    expect(await owner()).toEqual({ runnerId: TEST_RUNNER_ID, pendingRunnerId: null });
    announced.length = 0;

    await Effect.runPromise(prepared.rollback());

    expect(await owner()).toEqual({ runnerId: null, pendingRunnerId: null });
    expect(announced).toEqual([target.taskId]);
    expect(await Effect.runPromise(store.reserveTaskRunner(target))).toBe("reserved");
  });

  test("stays when an earlier launch assigned the task or a session is saved", async () => {
    const { store, target, service, owner } = await setup();
    const prepare = () =>
      Effect.runPromise(service.prepare({ ...buildPreparation, taskId: target.taskId }));
    await Effect.runPromise(store.reserveTaskRunner(target));
    await Effect.runPromise(store.settleTaskRunner(target, "prepared"));
    await Effect.runPromise((await prepare()).rollback());
    expect(await owner()).toEqual({ runnerId: TEST_RUNNER_ID, pendingRunnerId: null });

    await Effect.runPromise(store.releaseTaskRunner(target));
    expect((await owner()).runnerId).toBeNull();
    const first = await prepare();
    await Effect.runPromise(
      store.upsertAgentSession({
        ...target,
        ownershipScope: { catalogRevision: 0, workspaces: [{ workspaceId: "repo" }] },
        session: createAgentSessionRecord({ externalSessionId: "saved", role: "build" }),
      }),
    );
    await Effect.runPromise(first.rollback());
    expect((await owner()).runnerId).toBe(TEST_RUNNER_ID);
  });
});

describe("task session preparation in a new worktree", () => {
  test("runs the worktree actions in the new worktree after configured files are copied", async () => {
    const calls: unknown[] = [];
    const service = createNewWorktreeService(calls, recordedCommand(calls));

    const prepared = await Effect.runPromise(service.prepare(buildPreparation));

    expect(prepared.workingDirectory).toBe(worktreePath);
    // The dispatch starts only after the task has a reservation.
    expect(calls).toContainEqual({
      type: "reserve",
      workspaceId: "repo",
      taskId: "task-1",
      runnerId: TEST_RUNNER_ID,
    });
    expect(calls).toContainEqual({ type: "runWorktreeActions", worktreePath });
    const types = callTypes(calls);
    expect(types.filter((type) => type === "runWorktreeActions")).toHaveLength(1);
    expect(types.indexOf("reserve")).toBeLessThan(types.indexOf("createWorktree"));
    expect(types.indexOf("copyConfiguredPaths")).toBeGreaterThan(types.indexOf("createWorktree"));
    expect(types.indexOf("runWorktreeActions")).toBeGreaterThan(
      types.indexOf("copyConfiguredPaths"),
    );
  });

  test("fails with the action message and removes the new worktree and branch", async () => {
    const calls: unknown[] = [];
    const service = createNewWorktreeService(calls, recordedCommand(calls, 1));

    const result = await Effect.runPromise(Effect.result(service.prepare(buildPreparation)));

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      // The last output in the message depends on the shell of the machine.
      expect(result.failure.message).toStartWith('"Install" stopped with exit code 1.');
    }
    expect(calls).toContainEqual({
      type: "removeWorktree",
      repoPath: "/repo",
      worktreePath,
      force: true,
    });
    expect(calls).toContainEqual({
      type: "deleteLocalBranch",
      repoPath: "/repo",
      branch: "odt/task-1-task-1",
      force: true,
    });
    // The rollback deletes the tracking ref only while it holds the commit that the setup wrote.
    expect(calls).toContainEqual({
      type: "deleteOwnedReference",
      repoPath: "/repo",
      ref: "refs/remotes/origin/odt/task-1-task-1",
      oid: "c0ffee",
    });
  });

  test("an interruption during the upstream setup still removes the tracking ref it created", async () => {
    const calls: unknown[] = [];
    const setupStarted = Promise.withResolvers<void>();
    const finishSetup = Promise.withResolvers<void>();
    const service = createNewWorktreeService(calls, recordedCommand(calls), action(true), {
      configureBranchUpstream: () =>
        Effect.gen(function* () {
          setupStarted.resolve();
          yield* Effect.promise(() => finishSetup.promise);
          return { ref: "refs/remotes/origin/odt/task-1-task-1", oid: "c0ffee" };
        }),
    });

    const fiber = Effect.runFork(service.prepare(buildPreparation));
    await setupStarted.promise;
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber));
    finishSetup.resolve();
    await interrupted;

    expect(callTypes(calls)).not.toContain("copyConfiguredPaths");
    expect(calls).toContainEqual({
      type: "deleteOwnedReference",
      repoPath: "/repo",
      ref: "refs/remotes/origin/odt/task-1-task-1",
      oid: "c0ffee",
    });
  });

  test("closes the action terminals before a later rollback removes the worktree", async () => {
    const calls: unknown[] = [];
    const pty = makePty();
    // For each worktree removal, whether the action terminal was already stopped.
    const stoppedAtRemoval: boolean[] = [];
    const service = createNewWorktreeService(calls, pty.port, action(false), {
      removeWorktree: () =>
        Effect.sync(() => {
          stoppedAtRemoval.push(pty.operations.includes("terminate"));
        }),
    });
    const prepared = await Effect.runPromise(service.prepare(buildPreparation));

    await Effect.runPromise(prepared.rollback());

    expect(stoppedAtRemoval).toEqual([true]);
    expect(calls).toContainEqual({
      type: "deleteLocalBranch",
      repoPath: "/repo",
      branch: "odt/task-1-task-1",
      force: true,
    });
  });

  test("keeps the worktree and branch when an action terminal cannot stop", async () => {
    const calls: unknown[] = [];
    const pty = makePty();
    pty.failTerminate();
    const service = createNewWorktreeService(calls, pty.port, action(false));
    const prepared = await Effect.runPromise(service.prepare(buildPreparation));

    expect((await Effect.runPromise(Effect.flip(prepared.rollback()))).message).toContain(
      `OpenDucktor kept the worktree at ${worktreePath}`,
    );
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "deleteLocalBranch" }));
  });
});
