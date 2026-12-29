import { createFilesystemPortTestDouble } from "../../test-support/service-test-doubles";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";
import { createCheckoutReads } from "../runner-steps/git/checkout-reads";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import { withSettingsConfigMutationTestMethods } from "../../test-support/settings-config-mutations";
import type {
  CommitsAheadBehind,
  GitFileDiff,
  FileStatus,
  GitBranch,
  GitCommitAllResult,
  GitConflictAbortResult,
  GitCurrentBranch,
  GitPullBranchResult,
  GitPushBranchResult,
  GitRebaseAbortResult,
  GitRebaseBranchResult,
  GlobalConfig,
} from "@openducktor/contracts";
import { globalConfigSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type {
  MachineGitPort,
  GitPushBranchOptions,
  GitRemote,
  GitWorktreeStatusData,
} from "../../ports/git-port";
import type { ServerConfig, SettingsConfigPort } from "../../ports/settings-config-port";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import { createRemoteFetchService } from "./remote-fetch-service";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { createCheckoutGitService, gitTestCheckout } from "./test-support/git-service";
import { createGitWorktreeCreationService } from "./workspace-worktree-creation";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createWorkspaceCheckoutsTestDouble } from "../../test-support/runner-store-test-doubles";

type FakeGitPortInput = {
  canonicalPaths?: Record<string, string>;
  gitRepositories?: string[];
  /** Maps each linked worktree root to the repository that registered it. */
  linkedWorktrees?: Record<string, string>;
  /** Shared checkouts are registered worktrees unless listed here. */
  unregisteredWorktrees?: string[];
  repositoryRoots?: Record<string, string>;
  branches?: Record<string, GitBranch[]>;
  currentBranches?: Record<string, GitCurrentBranch>;
  remotes?: Record<string, GitRemote[]>;
  statuses?: Record<string, FileStatus[]>;
  diffs?: Record<string, GitFileDiff[]>;
  worktreeStatuses?: Record<string, GitWorktreeStatusData>;
  switchedBranches?: Record<string, GitCurrentBranch>;
  aheadBehind?: Record<string, CommitsAheadBehind>;
  /** The remotes that a fetch of a working directory and target uses. */
  fetchRemotes?: Record<string, string[]>;
  pullResults?: Record<string, GitPullBranchResult>;
  commitResults?: Record<string, GitCommitAllResult>;
  pushResults?: Record<string, GitPushBranchResult>;
  rebaseBranchResults?: Record<string, GitRebaseBranchResult>;
  rebaseAbortResults?: Record<string, GitRebaseAbortResult>;
  conflictAbortResults?: Record<string, GitConflictAbortResult>;
  calls?: string[];
  removeWorktreeErrors?: Record<string, Error>;
  ancestorResults?: Record<string, boolean>;
  existingRefs?: string[];
};
const createFakeGitPort = ({
  canonicalPaths = {},
  gitRepositories = [],
  linkedWorktrees = {},
  unregisteredWorktrees = [],
  repositoryRoots = {},
  branches = {},
  currentBranches = {},
  remotes = {},
  statuses = {},
  diffs = {},
  worktreeStatuses = {},
  switchedBranches = {},
  aheadBehind = {},
  fetchRemotes = {},
  pullResults = {},
  commitResults = {},
  pushResults = {},
  rebaseBranchResults = {},
  rebaseAbortResults = {},
  conflictAbortResults = {},
  calls = [],
  removeWorktreeErrors = {},
  ancestorResults = {},
  existingRefs,
}: FakeGitPortInput = {}): MachineGitPort =>
  ({
    isBranchIncluded: () => Effect.die(new Error("unexpected branch inclusion")),
    clone: () => Effect.die(new Error("unexpected clone")),
    cancelClone: () => Effect.die(new Error("unexpected clone cancel")),
    isMergeIncluded: () => Effect.die(new Error("unexpected merge inclusion")),
    renameCheckedOutBranch: () => Effect.die(new Error("unexpected branch rename")),
    restoreDeletedBranch: () => Effect.die(new Error("unexpected branch restore")),
    readPublicationTarget: () => Effect.die(new Error("unexpected publication target")),
    inspectPublication: () => Effect.die(new Error("unexpected publication inspect")),
    pushBoundPublication: () => Effect.die(new Error("unexpected bound publication")),
    listRefTips: () => Effect.die(new Error("unexpected ref tip list")),
    listRefNames: () => Effect.die(new Error("unexpected ref name list")),
    countCommitsAhead: () => Effect.die(new Error("unexpected ahead count")),
    mergeTreeOids: () => Effect.die(new Error("unexpected merge tree")),
    readReflogs: () => Effect.die(new Error("unexpected reflog read")),
    readBranchRefs: () => Effect.die(new Error("unexpected branch refs read")),
    canonicalizePath(path) {
      return Effect.tryPromise({
        try: async () => {
          const canonicalPath =
            canonicalPaths[path] ??
            (Object.values(canonicalPaths).includes(path) ? path : undefined);
          if (!canonicalPath) {
            throw new Error(`missing path fixture: ${path}`);
          }
          return canonicalPath;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    isGitRepository(path) {
      return Effect.tryPromise({
        try: async () => {
          return gitRepositories.includes(path);
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getRepositoryRoot(path) {
      return Effect.succeed(repositoryRoots[path] ?? path);
    },
    // A linked worktree shares the Git directory of its repository.
    readCheckout(path) {
      if (!gitRepositories.includes(path)) return Effect.succeed(null);
      const root = repositoryRoots[path] ?? path;
      return Effect.succeed({ root, commonDirectory: `${linkedWorktrees[root] ?? root}/.git` });
    },
    isRegisteredWorktree(repoPath, worktreePath) {
      return Effect.succeed(
        linkedWorktrees[worktreePath] === repoPath && !unregisteredWorktrees.includes(worktreePath),
      );
    },
    listWorktrees() {
      return Effect.die(new Error("unexpected list worktrees"));
    },
    confirmWorktree() {
      return Effect.die(new Error("unexpected worktree confirmation"));
    },
    hasGitEntry() {
      return Effect.die(new Error("unexpected Git entry read"));
    },
    // Without a rebase in progress, a detached HEAD has no upstream, as in the Git adapter.
    getTrackedUpstreamReference(workingDir) {
      const branch = currentBranches[workingDir] ?? { detached: true };
      return Effect.succeed(branch.detached ? null : "refs/remotes/origin/main");
    },
    referenceExists(workingDir, reference) {
      calls.push(`referenceExists:${workingDir}:${reference}`);
      return Effect.succeed(
        existingRefs === undefined || existingRefs.includes(`${workingDir}:${reference}`),
      );
    },
    listRemoteNames() {
      return Effect.succeed([]);
    },
    listRemotes(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return remotes[workingDir] ?? [];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    listRemoteEndpoints(workingDir) {
      return Effect.succeed(
        (remotes[workingDir] ?? []).map((remote) => ({
          name: remote.name,
          fetchUrls: [remote.url],
          pushUrls: [remote.url],
        })),
      );
    },
    listBranches(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return branches[workingDir] ?? [];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getFileTreeContext() {
      return Effect.die("Unexpected getFileTreeContext");
    },
    releaseReadCaptures() {
      return Effect.void;
    },
    listFileRegions() {
      return Effect.die("Unexpected listFileRegions");
    },
    listTrackedPaths() {
      return Effect.die("Unexpected listTrackedPaths");
    },
    listFiles() {
      return Effect.succeed([]);
    },
    getCurrentBranch(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return currentBranches[workingDir] ?? { detached: true };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getStatus(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return statuses[workingDir] ?? [];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    listChangedFiles() {
      return Effect.succeed([]);
    },
    getFilePatch() {
      return Effect.die(new Error("Unexpected patch read"));
    },
    getDiff(workingDir, targetBranch) {
      return Effect.tryPromise({
        try: async () => {
          return diffs[`${workingDir}|${targetBranch ?? ""}`] ?? [];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getWorktreeStatusData(workingDir, targetBranch, diffScope) {
      return Effect.tryPromise({
        try: async () => {
          return (
            worktreeStatuses[`${workingDir}|${targetBranch}|${diffScope}`] ?? {
              currentBranch: { detached: true },
              fileStatuses: [],
              fileDiffs: [],
              targetAheadBehind: { ahead: 0, behind: 0 },
              upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getWorktreeStatusSummaryData() {
      return Effect.die(new Error("unexpected worktree status summary"));
    },
    switchBranch(workingDir, branch, create) {
      return Effect.tryPromise({
        try: async () => {
          return (
            switchedBranches[`${workingDir}|${branch}|${String(create)}`] ?? {
              name: branch,
              detached: false,
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    createWorktree(repoPath, worktreePath, branch, createBranch) {
      return Effect.tryPromise({
        try: async () => {
          calls.push(
            `createWorktree:${repoPath}|${worktreePath}|${branch}|${String(createBranch)}`,
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    configureBranchUpstream() {
      return Effect.succeed(null);
    },
    deleteOwnedReference() {
      return Effect.void;
    },
    removeWorktree(repoPath, worktreePath, force) {
      return Effect.tryPromise({
        try: async () => {
          calls.push(`removeWorktree:${repoPath}|${worktreePath}|${String(force)}`);
          const error = removeWorktreeErrors[`${repoPath}|${worktreePath}|${String(force)}`];
          if (error) {
            throw error;
          }
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    deleteLocalBranch(repoPath, branch, force) {
      return Effect.tryPromise({
        try: async () => {
          calls.push(`deleteLocalBranch:${repoPath}|${branch}|${String(force)}`);
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    isAncestor(workingDir, ancestor, descendant) {
      return Effect.tryPromise({
        try: async () => {
          return ancestorResults[`${workingDir}|${ancestor}|${descendant}`] ?? true;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    suggestedSquashCommitMessage() {
      return Effect.tryPromise({
        try: async () => {
          return undefined;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    mergeBranch() {
      return Effect.tryPromise({
        try: async () => {
          throw new Error("unexpected merge branch");
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    restoreWorktreeToReference() {
      return Effect.succeed(true);
    },
    commitsAheadBehind(workingDir, targetBranch) {
      return Effect.tryPromise({
        try: async () => {
          return aheadBehind[`${workingDir}|${targetBranch}`] ?? { ahead: 0, behind: 0 };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    resolveFetchRemotes(workingDir, targetBranch) {
      return Effect.succeed(fetchRemotes[`${workingDir}|${targetBranch}`] ?? []);
    },
    fetchRemote(repoPath, remote) {
      calls.push(`fetch:${repoPath}:${remote}`);
      return Effect.succeed(`Fetched ${remote}`);
    },
    pullBranch(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return (
            pullResults[workingDir] ?? {
              outcome: "up_to_date",
              output: "No upstream commits to pull",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    commitAll(workingDir, message) {
      return Effect.tryPromise({
        try: async () => {
          return (
            commitResults[`${workingDir}|${message}`] ?? {
              outcome: "no_changes",
              output: "No staged changes to commit",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    pushBranch(workingDir, branch, options?: GitPushBranchOptions) {
      return Effect.tryPromise({
        try: async () => {
          const key = `${workingDir}|${branch}|${options?.remote ?? ""}|${String(options?.setUpstream)}|${String(options?.forceWithLease)}`;
          return (
            pushResults[key] ?? {
              outcome: "pushed",
              remote: options?.remote ?? "origin",
              branch,
              output: "Pushed",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    rebaseBranch(workingDir, targetBranch) {
      return Effect.tryPromise({
        try: async () => {
          return (
            rebaseBranchResults[`${workingDir}|${targetBranch}`] ?? {
              outcome: "rebased",
              output: "Successfully rebased",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    rebaseAbort(workingDir) {
      return Effect.tryPromise({
        try: async () => {
          return (
            rebaseAbortResults[workingDir] ?? {
              outcome: "aborted",
              output: "Successfully aborted rebase",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getLocalChanges() {
      return Effect.die(new Error("unexpected local changes read"));
    },
    changeSelection() {
      return Effect.die(new Error("unexpected change selection"));
    },
    getHistoryPage() {
      return Effect.die(new Error("unexpected history read"));
    },
    commitStaged() {
      return Effect.die(new Error("unexpected staged commit"));
    },
    abortConflict(workingDir, operation) {
      return Effect.tryPromise({
        try: async () => {
          return (
            conflictAbortResults[`${workingDir}|${operation}`] ?? {
              output: "Conflict operation aborted",
            }
          );
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  }) satisfies MachineGitPort;
const createFakeSettingsConfig = (config: ServerConfig): SettingsConfigPort =>
  withSettingsConfigMutationTestMethods({
    readConfig() {
      return Effect.tryPromise({
        try: async () => {
          return config;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    updateConfig(change) {
      return Effect.tryPromise({
        try: async () => {
          config = change(
            structuredClone(config),
            Object.values(structuredClone(config).workspaces),
          );
          return config;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  });
const createFakeWorktreeFiles = (calls: string[] = []): MachineWorktreeFilePort => ({
  prepareWorktreeAliasRemoval: () => Effect.die(new Error("Unexpected alias removal")),
  countLeftoverFiles: () => Effect.succeed(null),
  resolveWorktreeRemovalPath: () => Effect.die(new Error("Unexpected removal path resolution")),
  ensureDirectory(path) {
    return Effect.tryPromise({
      try: async () => {
        calls.push(`ensureDirectory:${path}`);
      },
      catch: (cause) =>
        new HostOperationError({
          operation: "test.effect",
          message: cause instanceof Error ? cause.message : String(cause),
          cause: cause,
        }),
    });
  },
  copyConfiguredPaths(repoPath, worktreePath, relativePaths) {
    return Effect.tryPromise({
      try: async () => {
        calls.push(`copyConfiguredPaths:${repoPath}|${worktreePath}|${relativePaths.join(",")}`);
      },
      catch: (cause) =>
        new HostOperationError({
          operation: "test.effect",
          message: cause instanceof Error ? cause.message : String(cause),
          cause: cause,
        }),
    });
  },
  removePathIfPresent(path) {
    return Effect.tryPromise({
      try: async () => {
        calls.push(`removePathIfPresent:${path}`);
      },
      catch: (cause) =>
        new HostOperationError({
          operation: "test.effect",
          message: cause instanceof Error ? cause.message : String(cause),
          cause: cause,
        }),
    });
  },
  resolveWorktreePath(repoPath, worktreePath) {
    return worktreePath.startsWith("/") ? worktreePath : `${repoPath}/${worktreePath}`;
  },
  resolvePathWithinRoot(root, candidate) {
    return Effect.succeed({
      canonicalPath: candidate,
      cleanupPath: candidate,
      isSymlink: false,
      kind:
        candidate !== root && candidate.startsWith(`${root}/`)
          ? ("descendant" as const)
          : ("outside" as const),
    });
  },
  pathIsWithinRoot(root, candidate) {
    return Effect.tryPromise({
      try: async () => {
        return candidate === root || candidate.startsWith(`${root}/`);
      },
      catch: (cause) =>
        new HostOperationError({
          operation: "test.effect",
          message: cause instanceof Error ? cause.message : String(cause),
          cause: cause,
        }),
    });
  },
});
const createConfig = (): GlobalConfig =>
  globalConfigSchema.parse({
    version: 4,
    workspaces: {
      repo: repoConfigFixture({
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/canonical/repo" } }],
        worktreeCopyPaths: [".env"],
      }),
    },
  });
describe("createGitService", () => {
  test("resolves the selected branch upstream and the worktree default target", async () => {
    const calls: string[] = [];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/repo", "/worktree": "/worktree" },
        gitRepositories: ["/repo", "/worktree"],
        linkedWorktrees: { "/worktree": "/repo" },
        currentBranches: {
          "/repo": { name: "main", detached: false, revision: "abc" },
          "/worktree": { name: "feature", detached: false, revision: "def" },
        },
        existingRefs: ["/repo:refs/remotes/origin/main", "/worktree:refs/remotes/origin/main"],
        calls,
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({ ...gitTestCheckout, target: { branch: "@{upstream}" } }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          ...gitTestCheckout,
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    expect(calls).toContain("referenceExists:/worktree:refs/remotes/origin/main");
  });
  test("reports an unavailable target without replacing the selected working directory", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/repo", "/worktree": "/worktree" },
        gitRepositories: ["/repo", "/worktree"],
        linkedWorktrees: { "/worktree": "/repo" },
        currentBranches: { "/worktree": { name: "feature", detached: false, revision: "def" } },
        existingRefs: [],
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          ...gitTestCheckout,
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        }),
      ),
    ).resolves.toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("origin/main"),
    });
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          ...gitTestCheckout,
          workingDir: "/worktree",
          target: { branch: "@{upstream}" },
        }),
      ),
    ).resolves.toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("unavailable"),
    });
  });
  test("compares a detached worktree with an explicit target", async () => {
    const calls: string[] = [];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/repo", "/worktree": "/worktree" },
        gitRepositories: ["/repo", "/worktree"],
        linkedWorktrees: { "/worktree": "/repo" },
        currentBranches: { "/worktree": { detached: true } },
        existingRefs: ["/worktree:refs/remotes/origin/main"],
        calls,
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          ...gitTestCheckout,
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          ...gitTestCheckout,
          workingDir: "/worktree",
          target: { branch: "@{upstream}" },
        }),
      ),
    ).resolves.toMatchObject({ kind: "unavailable", reason: expect.stringContaining("detached") });
    expect(calls).toContain("referenceExists:/worktree:refs/remotes/origin/main");
  });
  test("returns branches from the canonical repository path", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        branches: {
          "/canonical/repo": [
            { name: "main", isCurrent: true, isRemote: false },
            { name: "origin/main", isCurrent: false, isRemote: true },
          ],
        },
      }),
      () => "/repo",
    );
    await expect(Effect.runPromise(service.getBranches(gitTestCheckout))).resolves.toEqual([
      { name: "main", isCurrent: true, isRemote: false },
      { name: "origin/main", isCurrent: false, isRemote: true },
    ]);
  });
  test("uses an authorized linked worktree for current branch reads", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        currentBranches: {
          "/canonical/worktree": {
            name: "feature/electron",
            detached: false,
            revision: "abc123",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(service.getCurrentBranch({ ...gitTestCheckout, workingDir: "/worktree" })),
    ).resolves.toEqual({
      name: "feature/electron",
      detached: false,
      revision: "abc123",
    });
  });
  test("returns file statuses from the canonical repository path", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        statuses: {
          "/canonical/repo": [
            { path: "src/main.ts", status: "modified", staged: false },
            { path: "src/new.ts", status: "added", staged: true },
          ],
        },
      }),
      () => "/repo",
    );
    await expect(Effect.runPromise(service.getStatus(gitTestCheckout))).resolves.toEqual([
      { path: "src/main.ts", status: "modified", staged: false },
      { path: "src/new.ts", status: "added", staged: true },
    ]);
  });
  test("rejects a working directory outside the authorized repository", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/outside": "/canonical/outside",
        },
        gitRepositories: ["/canonical/repo", "/canonical/outside"],
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(service.getStatus({ ...gitTestCheckout, workingDir: "/outside" })),
    ).rejects.toThrow(
      "working_dir is not within authorized repository or linked worktrees: /outside",
    );
  });
  test("rejects a checkout that shares the repository but is no longer a registered worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo", "/stale": "/canonical/stale" },
        gitRepositories: ["/canonical/repo", "/canonical/stale"],
        linkedWorktrees: { "/canonical/stale": "/canonical/repo" },
        unregisteredWorktrees: ["/canonical/stale"],
        statuses: { "/canonical/stale": [] },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(service.getStatus({ ...gitTestCheckout, workingDir: "/stale" })),
    ).rejects.toThrow(
      "working_dir is in a checkout that Git no longer lists as a worktree of the repository: /stale. If you moved this worktree, run git worktree repair in it and retry.",
    );
  });
  test("reads a directory inside the repository checkout without worktree checks", async () => {
    const statuses: FileStatus[] = [{ path: "a.ts", status: "modified", staged: false }];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo", "/repo/src": "/canonical/repo/src" },
        repositoryRoots: { "/canonical/repo/src": "/canonical/repo" },
        gitRepositories: ["/canonical/repo", "/canonical/repo/src"],
        statuses: { "/canonical/repo/src": statuses },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(service.getStatus({ ...gitTestCheckout, workingDir: "/repo/src" })),
    ).resolves.toEqual(statuses);
  });
  test("reads a directory inside a registered worktree at the requested directory", async () => {
    const statuses: FileStatus[] = [{ path: "src/a.ts", status: "modified", staged: false }];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree/src": "/canonical/worktree/src",
          "/canonical/worktree": "/canonical/worktree",
        },
        repositoryRoots: { "/canonical/worktree/src": "/canonical/worktree" },
        gitRepositories: ["/canonical/repo", "/canonical/worktree/src", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        statuses: { "/canonical/worktree/src": statuses },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(service.getStatus({ ...gitTestCheckout, workingDir: "/worktree/src" })),
    ).resolves.toEqual(statuses);
  });
  test("returns commits ahead and behind from an authorized worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        aheadBehind: {
          "/canonical/worktree|origin/main": { ahead: 3, behind: 2 },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.commitsAheadBehind({
          ...gitTestCheckout,
          targetBranch: "origin/main",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({ ahead: 3, behind: 2 });
  });
  test("switches a repository branch", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        switchedBranches: {
          "/canonical/repo|feature/electron|false": {
            name: "feature/electron",
            detached: false,
            revision: "abc123",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.switchBranch({
          ...gitTestCheckout,
          branch: "feature/electron",
          create: false,
        }),
      ),
    ).resolves.toEqual({
      name: "feature/electron",
      detached: false,
      revision: "abc123",
    });
  });
  test("forwards switch branch create flag", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        switchedBranches: {
          "/canonical/repo|feature/new|true": {
            name: "feature/new",
            detached: false,
            revision: "def456",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.switchBranch({
          ...gitTestCheckout,
          branch: "feature/new",
          create: true,
        }),
      ),
    ).resolves.toEqual({
      name: "feature/new",
      detached: false,
      revision: "def456",
    });
  });
  test("fetches remotes from an authorized worktree once for its repository", async () => {
    const calls: string[] = [];
    const gitPort = createFakeGitPort({
      canonicalPaths: {
        "/repo": "/canonical/repo",
        "/worktree": "/canonical/worktree",
      },
      gitRepositories: ["/canonical/repo", "/canonical/worktree"],
      linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
      fetchRemotes: { "/canonical/worktree|origin/main": ["origin"] },
      calls,
    });
    const service = createCheckoutGitService(gitPort, () => "/repo", {
      remoteFetch: createRemoteFetchService(gitPort),
    });
    const fetch = (force: boolean) =>
      Effect.runPromise(
        service.fetchRemote({
          ...gitTestCheckout,
          targetBranch: "origin/main",
          workingDir: "/worktree",
          force,
        }),
      );

    await expect(fetch(false)).resolves.toEqual({ outcome: "fetched", output: "Fetched origin" });
    await expect(fetch(false)).resolves.toEqual({
      outcome: "skipped_recent",
      output: "Skipped git fetch because a fetch of the last 5 minutes updated each remote.",
    });
    await expect(fetch(true)).resolves.toEqual({ outcome: "fetched", output: "Fetched origin" });
    // The fetch uses the repository, so every worktree of it shares the result.
    expect(calls.filter((call) => call.startsWith("fetch:"))).toEqual([
      "fetch:/canonical/repo:origin",
      "fetch:/canonical/repo:origin",
    ]);
  });
  test("skips the fetch when no remote applies", async () => {
    const gitPort = createFakeGitPort({
      canonicalPaths: { "/repo": "/canonical/repo" },
      gitRepositories: ["/canonical/repo"],
    });
    const service = createCheckoutGitService(gitPort, () => "/repo", {
      remoteFetch: createRemoteFetchService(gitPort),
    });
    await expect(
      Effect.runPromise(
        service.fetchRemote({ ...gitTestCheckout, targetBranch: "main", force: true }),
      ),
    ).resolves.toEqual({
      outcome: "skipped_no_remote",
      output:
        "Skipped git fetch because no applicable remote is configured for this repo or branch.",
    });
  });
  test("pulls an authorized worktree branch", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        pullResults: {
          "/canonical/worktree": {
            outcome: "pulled",
            output: "Fast-forward",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.pullBranch({
          ...gitTestCheckout,
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "pulled",
      output: "Fast-forward",
    });
  });
  test("commits all changes in an authorized worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        commitResults: {
          "/canonical/worktree|Ship Electron host": {
            outcome: "committed",
            commitHash: "abc123",
            output: "[feature abc123] Ship Electron host",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.commitAll({
          ...gitTestCheckout,
          message: "Ship Electron host",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "committed",
      commitHash: "abc123",
      output: "[feature abc123] Ship Electron host",
    });
  });
  test("pushes an authorized worktree branch", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        pushResults: {
          "/canonical/worktree|feature/electron|origin|true|false": {
            outcome: "pushed",
            remote: "origin",
            branch: "feature/electron",
            output: "Pushed",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.pushBranch({
          ...gitTestCheckout,
          branch: "feature/electron",
          remote: "origin",
          setUpstream: true,
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "pushed",
      remote: "origin",
      branch: "feature/electron",
      output: "Pushed",
    });
  });
  test("rebases an authorized worktree branch and preserves conflict results", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        rebaseBranchResults: {
          "/canonical/worktree|origin/main": {
            outcome: "conflicts",
            conflictedFiles: ["src/main.ts"],
            output: "CONFLICT (content): Merge conflict in src/main.ts",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.rebaseBranch({
          ...gitTestCheckout,
          targetBranch: "origin/main",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "conflicts",
      conflictedFiles: ["src/main.ts"],
      output: "CONFLICT (content): Merge conflict in src/main.ts",
    });
  });
  test("aborts rebase and conflict operations from an authorized worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        rebaseAbortResults: {
          "/canonical/worktree": {
            outcome: "aborted",
            output: "rebase aborted",
          },
        },
        conflictAbortResults: {
          "/canonical/worktree|direct_merge_squash": {
            output: "HEAD is now at abc123 feature",
          },
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.rebaseAbort({
          ...gitTestCheckout,
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "aborted",
      output: "rebase aborted",
    });
    await expect(
      Effect.runPromise(
        service.abortConflict({
          ...gitTestCheckout,
          operation: "direct_merge_squash",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      output: "HEAD is now at abc123 feature",
    });
  });
  test("removes a worktree in the managed folder of the checkout", async () => {
    const calls: string[] = [];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      () => "/repo",
      {
        filesystem: createFilesystemPortTestDouble({ exists: () => Effect.succeed(true) }),
        worktreeFiles: createFakeWorktreeFiles(calls),
      },
    );
    const result = await Effect.runPromise(
      service.removeWorktree({
        ...gitTestCheckout,
        worktreePath: "/managed/repo/task-1",
        force: true,
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toEqual([
      "removeWorktree:/canonical/repo|/managed/repo/task-1|true",
      "removePathIfPresent:/managed/repo/task-1",
    ]);
  });
  test("refuses existing paths outside managed roots before calling Git", async () => {
    const calls: string[] = [];
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      () => "/repo",
      {
        filesystem: createFilesystemPortTestDouble({ exists: () => Effect.succeed(true) }),
        worktreeFiles: createFakeWorktreeFiles(calls),
      },
    );

    await expect(
      Effect.runPromise(
        service.removeWorktree({
          ...gitTestCheckout,
          worktreePath: "/outside/recreated-data",
          force: true,
        }),
      ),
    ).rejects.toThrow("outside managed roots");
    expect(calls).toEqual([]);
  });
  test("names an unknown workspace and a workspace without a checkout with the server settings", async () => {
    const service = createCheckoutGitService(createFakeGitPort(), () => "/repo", {
      checkouts: createWorkspaceCheckoutsTestDouble(),
      workspaceSettings: {
        getLocalRepoConfig: (workspace) =>
          workspace === "known"
            ? Effect.succeed(repoConfigFixture({ workspaceId: "known", checkouts: [] }))
            : Effect.fail(
                new HostValidationError({
                  field: "workspaceId",
                  message: `Workspace is not configured: ${String(workspace)}`,
                }),
              ),
      },
    });
    const failure = (workspaceId: string) =>
      Effect.runPromise(Effect.flip(service.getStatus({ workspaceId })));

    expect((await failure("unknown")).message).toBe("Workspace is not configured: unknown");
    expect((await failure("known")).message).toBe(
      "Workspace known has no checkout on the selected runner. Set up the repository under Runners before continuing.",
    );
  });
  test("returns file diffs from an authorized worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        diffs: {
          "/canonical/worktree|origin/main": [
            {
              file: "src/main.ts",
              type: "modified",
              additions: 2,
              deletions: 1,
              diff: "@@ -1 +1 @@\n-old\n+new\n",
            },
          ],
        },
      }),
      () => "/repo",
    );
    await expect(
      Effect.runPromise(
        service.getDiff({
          ...gitTestCheckout,
          targetBranch: "origin/main",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual([
      {
        file: "src/main.ts",
        type: "modified",
        additions: 2,
        deletions: 1,
        diff: "@@ -1 +1 @@\n-old\n+new\n",
      },
    ]);
  });
  test("returns worktree status snapshots from an authorized worktree", async () => {
    const service = createCheckoutGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/worktree": "/canonical/worktree",
        },
        gitRepositories: ["/canonical/repo", "/canonical/worktree"],
        linkedWorktrees: { "/canonical/worktree": "/canonical/repo" },
        worktreeStatuses: {
          "/canonical/worktree|origin/main|target": {
            currentBranch: {
              name: "feature/electron",
              detached: false,
              revision: "abc123",
            },
            fileStatuses: [{ path: "src/main.ts", status: "modified", staged: false }],
            fileDiffs: [
              {
                file: "src/main.ts",
                type: "modified",
                additions: 2,
                deletions: 1,
                diff: "@@ -1 +1 @@\n-old\n+new\n",
              },
            ],
            targetAheadBehind: { ahead: 2, behind: 1 },
            upstreamAheadBehind: { outcome: "tracking", ahead: 3, behind: 0 },
            gitConflict: {
              operation: "rebase",
              currentBranch: "feature/electron",
              targetBranch: "origin/main",
              conflictedFiles: ["src/main.ts"],
              output: "rebase conflict",
            },
          },
        },
      }),
      () => "/repo",
    );
    const status = await Effect.runPromise(
      service.getWorktreeStatus({
        ...gitTestCheckout,
        targetBranch: "origin/main",
        diffScope: "target",
        workingDir: "/worktree",
      }),
    );
    expect(status.currentBranch.name).toBe("feature/electron");
    expect(status.gitConflict?.workingDir).toBe("/canonical/worktree");
    expect(status.snapshot).toMatchObject({
      effectiveWorkingDir: "/canonical/worktree",
      targetBranch: "origin/main",
      diffScope: "target",
      hashVersion: 1,
    });
    expect(status.snapshot.statusHash).toMatch(/^[0-9a-f]{16}$/);
    expect(status.snapshot.diffHash).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("createGitWorktreeCreationService", () => {
  const createService = (config: GlobalConfig, calls: string[]) => {
    const git = createFakeGitPort({
      canonicalPaths: { "/canonical/repo": "/canonical/repo" },
      gitRepositories: ["/canonical/repo"],
      calls,
    });
    const checkouts = createWorkspaceCheckoutsTestDouble(
      Object.values(config.workspaces).flatMap(({ workspaceId, checkouts }) =>
        checkouts.flatMap(({ checkout }) =>
          checkout ? [{ workspaceId, repoPath: checkout.repoPath, worktreeBasePath: null }] : [],
        ),
      ),
    );
    return createGitWorktreeCreationService({
      git,
      checkoutReads: createCheckoutReads({
        git,
        filesystem: createFilesystemPortTestDouble({}),
        worktreeBases: createTestWorktreeBases(),
        checkouts,
      }),
      worktreeFiles: createFakeWorktreeFiles(calls),
      settings: { files: createRepositoryFilesAdapter(), checkouts },
      repoConfigs: {
        settingsConfig: createFakeSettingsConfig(config),
        runnerId: TEST_RUNNER_ID,
        checkouts,
      },
    });
  };
  const request = (worktreePath: string) => ({
    ...gitTestCheckout,
    worktreePath,
    branch: "feature/task",
    createBranch: true,
  });
  test("creates a worktree in the checkout and copies the configured paths", async () => {
    const calls: string[] = [];
    const service = createService(createConfig(), calls);
    await expect(
      Effect.runPromise(service.createWorktree(request("/worktrees/repo-task"))),
    ).resolves.toEqual({ branch: "feature/task", worktreePath: "/worktrees/repo-task" });
    expect(calls).toEqual([
      "createWorktree:/canonical/repo|/worktrees/repo-task|feature/task|true",
      "copyConfiguredPaths:/canonical/repo|/worktrees/repo-task|.env",
    ]);
  });
  test("rejects dot segments before it reads the settings", async () => {
    const calls: string[] = [];
    const service = createService(createConfig(), calls);
    await expect(
      Effect.runPromise(service.createWorktree(request("/worktrees/link/./repo-task"))),
    ).rejects.toThrow("worktree path cannot contain '.' or '..' segments");
    expect(calls).toEqual([]);
  });
  test("fails for a workspace that the server does not know", async () => {
    const calls: string[] = [];
    const service = createService(globalConfigSchema.parse({ version: 4 }), calls);
    const error = await Effect.runPromise(
      Effect.flip(service.createWorktree(request("/worktrees/repo-task"))),
    );
    expect(error).toBeInstanceOf(HostValidationError);
    expect(error.message).toBe("Workspace is not configured: repo");
    expect(calls).toEqual([]);
  });
});
