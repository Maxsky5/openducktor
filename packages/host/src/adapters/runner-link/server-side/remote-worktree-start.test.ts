import { afterEach, describe, expect, test } from "bun:test";
import type { RepoAction } from "@openducktor/contracts";
import { RUNNER_OPERATIONS, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { Deferred, Effect, Fiber, Result } from "effect";
import { withStartupProgress } from "../../../application/agent-sessions/session-startup-progress";
import { recordStartupProgress } from "../../../application/agent-sessions/test-support/startup-progress-recording";
import { openEmbeddedRunnerLink } from "../../../composition/node/shared/embedded-runner-link";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { createRunnerSessionJournal } from "../../../infrastructure/runner-link/runner-session-journal";
import {
  operationResponder,
  refuseUnknownCommand,
} from "../../../interface/runner-link/runner-link-operations";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { waitFor } from "../../../test-support/wait-for";
import {
  admitProcessStarts,
  ignoreSessionFacts,
  unservedRunnerOperations,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createRunnerStoreTestPorts } from "../../../test-support/runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
  unexpectedEffectCall,
} from "../../../test-support/service-test-doubles";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import { createRemoteCheckoutReads, createRemoteWorktreeStart } from "./remote-worktree-start";
import { makePty } from "../../../application/terminals/test-support/terminal-service-harness";
import type { TerminalPtyPort } from "../../../ports/terminal-pty-port";
import { createRunnerWorkspaceToolsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const openLink = async (machine: {
  git?: Partial<MachineGitPort>;
  pathExists?: (path: string) => Effect.Effect<boolean>;
  canonicalizePath?: (path: string) => Effect.Effect<string, HostOperationError>;
  worktreeFiles?: Partial<MachineWorktreeFilePort>;
  branchClaims?: Partial<TaskBranchClaimsPort>;
  terminalPty?: TerminalPtyPort;
}) => {
  const link = await openRunnerCoreLink(
    {
      git: createGitPortTestDouble(machine.git ?? {}),
      filesystem: createFilesystemPortTestDouble({
        canonicalize: machine.canonicalizePath ?? ((path) => Effect.succeed(path)),
        exists: machine.pathExists ?? (() => Effect.succeed(false)),
        stat: () => Effect.succeed({ isDirectory: true }),
        join: (...parts) => parts.join("/"),
      }),
      worktreeFiles: createWorktreeFilePortTestDouble(machine.worktreeFiles ?? {}),
      // The runner has no checkout of workspace `repo`, so it uses the default worktree base.
      paths: createMachinePathsTestDouble({
        defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
        join: (...parts) => parts.join("/"),
      }),
      store: createRunnerStoreTestPorts({
        taskBranchClaims: createTaskBranchClaimsTestDouble(machine.branchClaims ?? {}),
      }),
      ...(machine.terminalPty && {
        workspaceTools: createRunnerWorkspaceToolsTestDouble({ terminalPty: machine.terminalPty }),
      }),
    },
    undefined,
    admitProcessStarts,
  );
  links.push(link);
  return {
    reads: createRemoteCheckoutReads(link.runner),
    starts: createRemoteWorktreeStart(link.runner),
  };
};

/** A Git port of a repository at `/repo` with the worktree `/repo-wt`. */
const checkoutGit = (overrides: Partial<MachineGitPort> = {}): Partial<MachineGitPort> => ({
  canonicalizePath: (path) => Effect.succeed(path),
  isGitRepository: (path) => Effect.succeed(path === "/repo"),
  readCheckout: (directory) =>
    Effect.succeed(
      directory === "/repo" || directory === "/repo-wt"
        ? { root: directory, commonDirectory: "/repo/.git" }
        : null,
    ),
  isRegisteredWorktree: () => Effect.succeed(true),
  ...overrides,
});

const startupRecorder = () => {
  const { progress, snapshots } = recordStartupProgress();
  return { progress, steps: () => snapshots.at(-1)?.steps ?? [] };
};

const noActions = { items: [], defaultActionId: null };

const taskSetupInput = {
  workspaceId: "repo",
  taskId: "task-1",
  repoPath: "/repo",
  worktreeBase: "/worktrees/repo",
  worktreePath: "/worktrees/repo/task-1",
  branch: "odt/task-1",
  startPoint: "origin/main",
  upstreamRemote: "origin",
  copyPaths: [".env"],
  actions: noActions,
};

const workspaceSetupInput = {
  workspaceId: "repo",
  sessionId: "session-1",
  actions: noActions,
  cleanup: "until_failure" as const,
  repoPath: "/repo",
  namespace: "/worktrees/repo/workspace-sessions",
  workingDirectory: "/worktrees/repo/workspace-sessions/chat",
  branch: "odt/chat",
  createBranch: true,
  startPoint: "refs/remotes/origin/main",
  upstreamRemote: "origin",
  copyPaths: [".env"],
  checkBranch: false,
};

describe("remote checkout reads", () => {
  test("reads the common directory of every peer checkout", async () => {
    const { reads } = await openLink({
      git: checkoutGit({
        canonicalizePath: (path) =>
          path === "/missing"
            ? Effect.fail(
                new HostOperationError({
                  operation: "git.canonicalizePath",
                  message: "missing",
                  cause: Object.assign(new Error("missing"), { code: "ENOENT" }),
                }),
              )
            : Effect.succeed(path),
        readCheckout: (directory) =>
          Effect.succeed(
            directory === "/plain" ? null : { root: directory, commonDirectory: "/repo/.git" },
          ),
      }),
    });

    const directories = await Effect.runPromise(
      reads.readCommonDirectories("/repo", ["/repo-wt", "/missing", "/plain"]),
    );

    expect(directories).toEqual({ current: "/repo/.git", peers: ["/repo/.git", null, null] });
  });
});

describe("remote worktree starts", () => {
  test("inspects a missing task worktree and keeps a failed read for its step", async () => {
    const { starts } = await openLink({
      git: checkoutGit({
        referenceExists: (_repoPath, reference) => Effect.succeed(reference === "origin/main"),
        listRefNames: () =>
          Effect.fail(
            new HostValidationError({ field: "repoPath", message: "Git cannot list refs." }),
          ),
        listRemoteNames: () => Effect.succeed(["origin"]),
      }),
    });

    const inspection = await Effect.runPromise(
      starts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-1",
        role: "build",
        targetWorkingDirectory: null,
        references: ["origin/main", "main"],
      }),
    );

    expect(inspection.isGitRepository).toBe(true);
    const worktree = inspection.worktree;
    if (worktree === null || !Result.isSuccess(worktree) || worktree.success.exists)
      throw new Error("expected a missing task worktree");
    expect(worktree.success.references).toEqual([
      { reference: "origin/main", exists: Result.succeed(true) },
      { reference: "main", exists: Result.succeed(false) },
    ]);
    const branchRefs = worktree.success.branchRefs;
    if (!Result.isFailure(branchRefs)) throw new Error("expected a failed branch ref read");
    expect(branchRefs.failure).toBeInstanceOf(HostValidationError);
    expect(branchRefs.failure.message).toBe("Git cannot list refs.");
  });

  test("prepares a task worktree and reports its startup steps", async () => {
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () =>
          Effect.succeed({ ref: "refs/remotes/origin/odt/task-1", oid: "c0ffee" }),
      },
      worktreeFiles: { ensureDirectory: () => Effect.void, copyConfiguredPaths: () => Effect.void },
    });
    const { progress, steps } = startupRecorder();

    const prepared = await Effect.runPromise(
      starts.prepareTask(taskSetupInput).pipe(withStartupProgress(progress)),
    );

    expect(prepared).toEqual({
      ownedTrackingRef: { ref: "refs/remotes/origin/odt/task-1", oid: "c0ffee" },
      terminalIds: [],
    });
    expect(steps()).toMatchObject([
      { id: "checkout", state: "completed" },
      { id: "upstream", state: "completed" },
      { id: "copies", state: "completed" },
    ]);
  });

  test("relays the result of an action that continues after the preparation", async () => {
    const pty = makePty();
    const { starts } = await openLink({
      git: { createWorktree: () => Effect.void },
      worktreeFiles: { ensureDirectory: () => Effect.void, copyConfiguredPaths: () => Effect.void },
      terminalPty: pty.port,
    });
    const { progress, steps } = startupRecorder();
    const dev: RepoAction = {
      id: "dev",
      icon: "play",
      name: "dev",
      command: "run dev",
      runOnWorktreeCreate: true,
      waitBeforeAgentStart: false,
    };

    const prepared = await Effect.runPromise(
      starts
        .prepareTask({
          ...taskSetupInput,
          upstreamRemote: null,
          copyPaths: [],
          actions: { items: [dev], defaultActionId: null },
        })
        .pipe(withStartupProgress(progress)),
    );

    expect(prepared.terminalIds).toHaveLength(1);
    expect(pty.startDirectories).toEqual(["/worktrees/repo/task-1"]);
    expect(steps().find((step) => step.id === "action:dev")).toMatchObject({ state: "running" });
    pty.exit(0);
    await waitFor(() => steps().find((step) => step.id === "action:dev")?.state === "completed");
  });

  test("rolls back a failed task preparation on the runner and keeps its message", async () => {
    const removed: string[] = [];
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () => Effect.succeed(null),
        isRegisteredWorktree: () => Effect.succeed(true),
        removeWorktree: (_repoPath, worktreePath) =>
          Effect.sync(() => {
            removed.push(worktreePath);
          }),
        deleteLocalBranch: (_repoPath, branch) =>
          Effect.sync(() => {
            removed.push(branch);
          }),
      },
      worktreeFiles: {
        ensureDirectory: () => Effect.void,
        copyConfiguredPaths: () =>
          Effect.fail(new HostValidationError({ field: "copyPaths", message: "Bad copy path." })),
        resolveWorktreePath: (_repoPath, worktreePath) => worktreePath,
        removePathIfPresent: () => Effect.void,
        pathIsWithinRoot: (root, candidate) => Effect.succeed(candidate.startsWith(`${root}/`)),
        resolvePathWithinRoot: (_root, candidate) =>
          Effect.succeed({
            canonicalPath: candidate,
            cleanupPath: candidate,
            isSymlink: false,
            kind: "descendant",
          }),
      },
    });
    const { progress, steps } = startupRecorder();

    const error = await Effect.runPromise(
      Effect.flip(starts.prepareTask(taskSetupInput).pipe(withStartupProgress(progress))),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error.message).toBe("Bad copy path.");
    expect(removed).toEqual(["/worktrees/repo/task-1", "odt/task-1"]);
    expect(steps().find((step) => step.id === "cleanup")).toMatchObject({ state: "completed" });
  });

  test("an interrupted task preparation cancels its operation, and the runner rolls back", async () => {
    const copyEntered = Deferred.makeUnsafe<void>();
    const branchDeleted = Deferred.makeUnsafe<void>();
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () => Effect.succeed(null),
        isRegisteredWorktree: () => Effect.succeed(true),
        removeWorktree: () => Effect.void,
        deleteLocalBranch: () => Deferred.succeed(branchDeleted, undefined),
      },
      worktreeFiles: {
        ensureDirectory: () => Effect.void,
        copyConfiguredPaths: () =>
          Deferred.succeed(copyEntered, undefined).pipe(Effect.andThen(Effect.never)),
        resolveWorktreePath: (_repoPath, worktreePath) => worktreePath,
        removePathIfPresent: () => Effect.void,
        pathIsWithinRoot: (root, candidate) => Effect.succeed(candidate.startsWith(`${root}/`)),
        resolvePathWithinRoot: (_root, candidate) =>
          Effect.succeed({
            canonicalPath: candidate,
            cleanupPath: candidate,
            isSymlink: false,
            kind: "descendant",
          }),
      },
    });

    const fiber = Effect.runFork(starts.prepareTask(taskSetupInput));
    await Effect.runPromise(Deferred.await(copyEntered));
    await Effect.runPromise(Fiber.interrupt(fiber));

    await Effect.runPromise(Deferred.await(branchDeleted));
  });

  test("rolls back a failed Workspace Session preparation and keeps its typed failure", async () => {
    const deletedRefs: string[] = [];
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () =>
          Effect.succeed({ ref: "refs/remotes/origin/odt/chat", oid: "c0ffee" }),
        isRegisteredWorktree: () => Effect.succeed(true),
        removeWorktree: () => Effect.void,
        referenceExists: () => Effect.succeed(false),
        deleteOwnedReference: (_repoPath, owned) =>
          Effect.sync(() => {
            deletedRefs.push(owned.ref);
          }),
      },
      worktreeFiles: {
        ensureDirectory: () => Effect.void,
        copyConfiguredPaths: () =>
          Effect.fail(new HostValidationError({ field: "copyPaths", message: "Bad copy path." })),
      },
    });

    const error = await Effect.runPromise(
      Effect.flip(starts.prepareWorkspace(workspaceSetupInput)),
    );

    expect(error).toBeInstanceOf(HostValidationError);
    expect(error.message).toBe("Bad copy path.");
    expect(deletedRefs).toEqual(["refs/remotes/origin/odt/chat"]);
  });

  test("keeps the typed failure of a Workspace Session upstream after the rollback", async () => {
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () =>
          Effect.fail(new HostOperationError({ operation: "git", message: "no remote branch" })),
        isRegisteredWorktree: () => Effect.succeed(false),
        referenceExists: () => Effect.succeed(false),
      },
      worktreeFiles: { ensureDirectory: () => Effect.void },
    });

    const error = await Effect.runPromise(
      Effect.flip(starts.prepareWorkspace(workspaceSetupInput)),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error.message).toBe("no remote branch");
  });

  test("an interrupted Workspace Session preparation cancels its operation, and the runner rolls back", async () => {
    const copyEntered = Deferred.makeUnsafe<void>();
    const worktreeRemoved = Deferred.makeUnsafe<void>();
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        configureBranchUpstream: () => Effect.succeed(null),
        isRegisteredWorktree: () => Effect.succeed(true),
        removeWorktree: () => Deferred.succeed(worktreeRemoved, undefined),
        referenceExists: () => Effect.succeed(false),
      },
      worktreeFiles: {
        ensureDirectory: () => Effect.void,
        copyConfiguredPaths: () =>
          Deferred.succeed(copyEntered, undefined).pipe(Effect.andThen(Effect.never)),
      },
    });

    const fiber = Effect.runFork(starts.prepareWorkspace(workspaceSetupInput));
    await Effect.runPromise(Deferred.await(copyEntered));
    await Effect.runPromise(Fiber.interrupt(fiber));

    await Effect.runPromise(Deferred.await(worktreeRemoved));
  });

  test("fails a Workspace Session setup that Git did not create", async () => {
    const { starts } = await openLink({
      git: {
        createWorktree: () =>
          Effect.fail(new HostOperationError({ operation: "git", message: "locked" })),
      },
      worktreeFiles: { ensureDirectory: () => Effect.void },
    });

    const error = await Effect.runPromise(
      Effect.flip(
        starts.prepareWorkspace({ ...workspaceSetupInput, upstreamRemote: null, copyPaths: [] }),
      ),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error.message).toContain(
      "Git did not confirm worktree creation at /worktrees/repo/workspace-sessions/chat",
    );
  });

  test("starts a Workspace Session action in the new worktree, and a rollback stops it", async () => {
    const pty = makePty();
    const { starts } = await openLink({
      git: {
        createWorktree: () => Effect.void,
        canonicalizePath: (path) => Effect.succeed(path),
        isRegisteredWorktree: () => Effect.succeed(true),
        removeWorktree: () => Effect.void,
        referenceExists: () => Effect.succeed(false),
      },
      worktreeFiles: { ensureDirectory: () => Effect.void, copyConfiguredPaths: () => Effect.void },
      terminalPty: pty.port,
    });
    const dev: RepoAction = {
      id: "dev",
      icon: "play",
      name: "dev",
      command: "run dev",
      runOnWorktreeCreate: true,
      waitBeforeAgentStart: false,
    };

    const prepared = await Effect.runPromise(
      starts.prepareWorkspace({
        ...workspaceSetupInput,
        upstreamRemote: null,
        copyPaths: [],
        actions: { items: [dev], defaultActionId: null },
      }),
    );
    expect(pty.startDirectories).toEqual(["/worktrees/repo/workspace-sessions/chat"]);

    await Effect.runPromise(
      starts.rollbackWorkspace({
        workspaceId: "repo",
        repoPath: "/repo",
        workingDirectory: prepared.canonicalPath,
        branch: "odt/chat",
        createBranch: false,
        cleanup: "until_failure",
        startFailure: "start failed",
        ownedTrackingRef: null,
        terminalIds: prepared.terminalIds,
      }),
    );
    expect(pty.operations).toContain("terminate");
  });

  test("fetches target refs on capable runners and blocks unverified remote starts on older runners", async () => {
    const fetchCalls: string[] = [];
    let refUpdated = false;
    const link = await openRunnerCoreLink(
      {
        git: createGitPortTestDouble(
          checkoutGit({
            fetchRemote: (_repoPath, remote) =>
              Effect.sync(() => {
                fetchCalls.push(remote);
                refUpdated = true;
                return `Fetched ${remote}`;
              }),
            referenceExists: (_repoPath, reference) =>
              Effect.succeed(refUpdated && reference === "refs/remotes/origin/main"),
            listRefNames: () => Effect.succeed([]),
            listRemoteNames: () => Effect.succeed(["origin"]),
          }),
        ),
        filesystem: createFilesystemPortTestDouble({
          canonicalize: (path) => Effect.succeed(path),
          exists: () => Effect.succeed(false),
          stat: () => Effect.succeed({ isDirectory: true }),
          join: (...parts) => parts.join("/"),
        }),
        worktreeFiles: createWorktreeFilePortTestDouble({
          resolveWorktreeRemovalPath: (path) => Effect.succeed(path),
        }),
        paths: createMachinePathsTestDouble({
          defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
          join: (...parts) => parts.join("/"),
        }),
        store: createRunnerStoreTestPorts({}),
      },
      undefined,
      admitProcessStarts,
    );
    links.push(link);

    const capableStarts = createRemoteWorktreeStart(link.runner);
    const capableInspection = await Effect.runPromise(
      capableStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-1",
        role: "build",
        targetWorkingDirectory: null,
        references: ["refs/remotes/origin/main"],
        fetchRemote: "origin",
      }),
    );
    expect(fetchCalls).toEqual(["origin"]);
    expect(
      capableInspection.worktree !== null &&
        Result.isSuccess(capableInspection.worktree) &&
        !capableInspection.worktree.success.exists &&
        capableInspection.worktree.success.references[0]?.exists,
    ).toEqual(Result.succeed(true));

    // Multiple references with an explicit fetchRemote fail fast instead of silently discarding earlier refs.
    const multiRefInspection = await Effect.runPromise(
      capableStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-multi-ref",
        role: "build",
        targetWorkingDirectory: null,
        references: ["refs/remotes/origin/main", "refs/remotes/origin/beta"],
        fetchRemote: "origin",
      }),
    );
    expect(
      multiRefInspection.worktree !== null &&
        Result.isSuccess(multiRefInspection.worktree) &&
        !multiRefInspection.worktree.success.exists &&
        multiRefInspection.worktree.success.fetch !== undefined &&
        Result.isFailure(multiRefInspection.worktree.success.fetch) &&
        multiRefInspection.worktree.success.fetch.failure.message,
    ).toContain("Expected a single target reference for remote origin, received 2.");
    expect(fetchCalls).toEqual(["origin"]);

    // Simulate an older runner lacking `worktree.fetch_target.v1` over a real embedded runner link:
    // its wire handlers return pre-capability responses without `fetch`/`fetchFailure`, and
    // `git.fetchRemoteShared` must not be called as an unverified worktree fetch.
    const legacyOperations: string[] = [];
    let legacyWorktreeExists = false;
    const legacyResponder = operationResponder(
      RUNNER_OPERATIONS,
      {
        ...unservedRunnerOperations(),
        "filesystem.canonicalize": ({ path }) =>
          Effect.sync(() => {
            legacyOperations.push("filesystem.canonicalize");
            return path;
          }),
        "git.isGitRepository": () =>
          Effect.sync(() => {
            legacyOperations.push("git.isGitRepository");
            return true;
          }),
        "git.fetchRemoteShared": () =>
          Effect.die(
            new Error("older runner fetch must not be used for unverified worktree starts"),
          ),
        "worktreeStart.inspectTask": (taskArgs) =>
          Effect.sync(() => {
            legacyOperations.push("worktreeStart.inspectTask");
            if (taskArgs.fetchRemote !== undefined) {
              throw new Error("older runner must not receive fetchRemote");
            }
            return {
              canonicalRepoPath: "/repo",
              isGitRepository: true,
              worktree: {
                ok: true,
                value: legacyWorktreeExists
                  ? { exists: true, checkout: { ok: true, value: null } }
                  : {
                      exists: false,
                      references: taskArgs.references.map((reference) => ({
                        reference,
                        exists: { ok: true, value: true },
                      })),
                      branchRefs: { ok: true, value: { refs: [], remotes: ["origin"] } },
                    },
              },
            };
          }),
        "worktreeStart.inspectWorkspaceRepository": (wsArgs) =>
          Effect.sync(() => {
            legacyOperations.push("worktreeStart.inspectWorkspaceRepository");
            if (wsArgs.newWorktree?.fetchRemote !== undefined) {
              throw new Error("older runner must not receive fetchRemote");
            }
            return {
              repoPath: "/repo",
              isGitRepository: true,
              startPointExists: true,
              worktree: {
                dirName: "chat",
                workingDirectory: "/worktrees/repo/workspace-sessions/chat",
                gatePath: "/worktrees/repo/workspace-sessions/chat",
              },
            };
          }),
        "worktreeStart.restoreWorkspace": (restoreArgs, _signal, emit) =>
          Effect.sync(() => {
            legacyOperations.push("worktreeStart.restoreWorkspace");
            if (restoreArgs.fetchRemote !== undefined) {
              throw new Error("older runner must not receive fetchRemote");
            }
            emit?.({ type: "prepared", prepared: { terminalIds: [] } });
            return null;
          }),
      },
      refuseUnknownCommand,
    );
    const legacyLink = await openEmbeddedRunnerLink({
      runnerId: TEST_RUNNER_ID,
      appVersion: "1.6.0-beta.1",
      recovery: {
        admission: { runnerId: TEST_RUNNER_ID, serverId: crypto.randomUUID(), appliedCursor: 0 },
        durable: createRunnerSessionJournal({
          lastCursor: () => Effect.succeed(0),
          readAfter: () => Effect.succeed({ lastCursor: 0, rows: [] }),
          prune: () => Effect.void,
          append: unexpectedEffectCall("runner", "appendSessionFact"),
        }),
        readCommitted: () => Effect.succeed(0),
      },
      runnerSide: () => legacyResponder,
      serverSide: () => ({
        responder: operationResponder(
          SERVER_REQUESTS,
          { ...unservedServerRequests(), ...admitProcessStarts },
          refuseUnknownCommand,
        ),
        onHostEvent: () => {},
        onHostEventBatch: () => {},
        applySessionFact: ignoreSessionFacts,
      }),
      reportFailure: (cause) => {
        throw cause;
      },
    });
    await legacyLink.startJournal();
    links.push({
      exchange: legacyLink.serverEnd.exchange,
      capabilities: new Set(),
      runner: legacyLink.serverEnd.runner,
      relayCommand: legacyLink.serverEnd.relayCommand,
      awaitJournalApplied: legacyLink.serverEnd.awaitJournalApplied,
      server: legacyLink.runnerEnd.server,
      publishHostEvent: legacyLink.runnerEnd.publishHostEvent,
      close: legacyLink.close,
    });

    const legacyStarts = createRemoteWorktreeStart(
      legacyLink.serverEnd.runner,
      Effect.succeed(new Set()),
    );

    // 1. New task with explicit remote target stops before creation and requires runner update.
    const legacyRemoteTask = await Effect.runPromise(
      legacyStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-remote",
        role: "build",
        targetWorkingDirectory: null,
        references: ["refs/remotes/origin/main"],
        fetchRemote: "origin",
      }),
    );
    expect(legacyRemoteTask.worktree !== null && Result.isSuccess(legacyRemoteTask.worktree)).toBe(
      true,
    );
    if (
      legacyRemoteTask.worktree === null ||
      !Result.isSuccess(legacyRemoteTask.worktree) ||
      legacyRemoteTask.worktree.success.exists
    ) {
      throw new Error("expected missing worktree fetch failure");
    }
    expect(
      legacyRemoteTask.worktree.success.fetch &&
        Result.isFailure(legacyRemoteTask.worktree.success.fetch) &&
        legacyRemoteTask.worktree.success.fetch.failure.message,
    ).toContain("worktree.fetch_target.v1");

    // 2. New task with @{upstream} also stops before creation on older runners.
    const legacyUpstreamTask = await Effect.runPromise(
      legacyStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-upstream",
        role: "build",
        targetWorkingDirectory: null,
        references: ["@{upstream}"],
        fetchRemote: null,
      }),
    );
    if (
      legacyUpstreamTask.worktree === null ||
      !Result.isSuccess(legacyUpstreamTask.worktree) ||
      legacyUpstreamTask.worktree.success.exists
    ) {
      throw new Error("expected missing worktree upstream failure");
    }
    expect(
      legacyUpstreamTask.worktree.success.fetch &&
        Result.isFailure(legacyUpstreamTask.worktree.success.fetch) &&
        legacyUpstreamTask.worktree.success.fetch.failure.message,
    ).toContain("Update the runner");

    // 3. Reusing an existing task worktree still succeeds on older runners (even with @{upstream}).
    legacyWorktreeExists = true;
    const legacyExistingTask = await Effect.runPromise(
      legacyStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-existing",
        role: "build",
        targetWorkingDirectory: null,
        references: ["@{upstream}"],
        fetchRemote: null,
      }),
    );
    expect(
      legacyExistingTask.worktree !== null &&
        Result.isSuccess(legacyExistingTask.worktree) &&
        legacyExistingTask.worktree.success.exists,
    ).toBe(true);

    // 4. Local-only targets still succeed on older runners.
    legacyWorktreeExists = false;
    const legacyLocalTask = await Effect.runPromise(
      legacyStarts.inspectTask({
        repoPath: "/repo",
        workspaceId: "repo",
        taskId: "task-local",
        role: "build",
        targetWorkingDirectory: null,
        references: ["refs/heads/local-only"],
        fetchRemote: null,
      }),
    );
    expect(
      legacyLocalTask.worktree !== null &&
        Result.isSuccess(legacyLocalTask.worktree) &&
        !legacyLocalTask.worktree.success.exists &&
        legacyLocalTask.worktree.success.references[0]?.exists,
    ).toEqual(Result.succeed(true));

    // 5. Workspace Session creation with remote target stops before creation; local/pinned succeed.
    const legacyWsRemote = await Effect.runPromise(
      legacyStarts.inspectWorkspaceRepository({
        workspaceId: "repo",
        repoPath: "/repo",
        newWorktree: {
          startPoint: "refs/remotes/origin/main",
          fetchRemote: "origin",
          dirName: "chat",
          sessionId: "s1",
        },
      }),
    );
    expect(legacyWsRemote.fetchFailure?.message).toContain("worktree.fetch_target.v1");
    expect(legacyWsRemote.worktree).toBeNull();

    const legacyWsLocal = await Effect.runPromise(
      legacyStarts.inspectWorkspaceRepository({
        workspaceId: "repo",
        repoPath: "/repo",
        newWorktree: {
          startPoint: "refs/heads/local-only",
          fetchRemote: null,
          dirName: "chat",
          sessionId: "s2",
        },
      }),
    );
    expect(legacyWsLocal.fetchFailure).toBeNull();
    expect(legacyWsLocal.startPointExists).toBe(true);

    // 6. Workspace Session restore with remote target stops before creation; local target succeeds.
    const legacyRestoreRemoteError = await Effect.runPromise(
      Effect.flip(
        legacyStarts.restoreWorkspace({
          workspaceId: "repo",
          sessionId: "s1",
          repoPath: "/repo",
          protectedBranch: "main",
          workingDirectory: "/worktrees/repo/workspace-sessions/chat",
          branch: "odt/chat",
          startPoint: "refs/remotes/origin/main",
          fetchRemote: "origin",
          targetBranchName: "origin/main",
          copyPaths: [],
          actions: noActions,
        }),
      ),
    );
    expect(legacyRestoreRemoteError.message).toContain("worktree.fetch_target.v1");

    const legacyRestoreLocal = await Effect.runPromise(
      legacyStarts.restoreWorkspace({
        workspaceId: "repo",
        sessionId: "s2",
        repoPath: "/repo",
        protectedBranch: "main",
        workingDirectory: "/worktrees/repo/workspace-sessions/chat",
        branch: "odt/chat",
        startPoint: "refs/heads/local-only",
        fetchRemote: null,
        targetBranchName: "local-only",
        copyPaths: [],
        actions: noActions,
      }),
    );
    expect(legacyRestoreLocal.terminalIds).toEqual([]);
    expect(legacyOperations).not.toContain("git.fetchRemoteShared");
  });
});
