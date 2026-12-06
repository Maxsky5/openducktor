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
import {
  HostDependencyError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import type {
  GitPort,
  GitPushBranchOptions,
  GitRemote,
  GitWorktreeStatusData,
} from "../../ports/git-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import { createGitService as createEffectGitService } from "./git-service";
import { createRemoteFetchService } from "./remote-fetch-service";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

const createGitService = (...args: Parameters<typeof createEffectGitService>) =>
  createEffectGitService(...args);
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
}: FakeGitPortInput = {}): GitPort =>
  ({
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
  }) satisfies GitPort;
const createFakeSettingsConfig = (
  config: GlobalConfig,
  existingPaths?: Set<string>,
): SettingsConfigPort =>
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
    defaultWorktreeBasePath(workspaceId) {
      return `/managed/${workspaceId}`;
    },
    defaultRepoWorktreeBasePath(repoPath) {
      return `/managed/${repoPath.split("/").at(-1) ?? "repo"}`;
    },
    resolveConfiguredPath(rawPath) {
      return rawPath === "~/worktrees" ? "/home/user/worktrees" : rawPath;
    },
    canonicalizePath(path) {
      return Effect.tryPromise({
        try: async () => {
          return path;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    pathExists(path) {
      return Effect.succeed(existingPaths === undefined || existingPaths.has(path));
    },
    join(...paths) {
      return paths.join("/");
    },
  });
const createFakeWorktreeFiles = (calls: string[] = []): WorktreeFilePort => ({
  prepareWorktreeAliasRemoval: () => Effect.die(new Error("Unexpected alias removal")),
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
      repo: repoConfigFixture({ repoPath: "/canonical/repo", worktreeCopyPaths: [".env"] }),
    },
  });
describe("createGitService", () => {
  test("resolves the selected branch upstream and the worktree default target", async () => {
    const calls: string[] = [];
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({ repoPath: "/repo", target: { branch: "@{upstream}" } }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          repoPath: "/repo",
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    expect(calls).toContain("referenceExists:/worktree:refs/remotes/origin/main");
  });
  test("reports an unavailable target without replacing the selected working directory", async () => {
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/repo", "/worktree": "/worktree" },
        gitRepositories: ["/repo", "/worktree"],
        linkedWorktrees: { "/worktree": "/repo" },
        currentBranches: { "/worktree": { name: "feature", detached: false, revision: "def" } },
        existingRefs: [],
      }),
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          repoPath: "/repo",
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
          repoPath: "/repo",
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
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/repo", "/worktree": "/worktree" },
        gitRepositories: ["/repo", "/worktree"],
        linkedWorktrees: { "/worktree": "/repo" },
        currentBranches: { "/worktree": { detached: true } },
        existingRefs: ["/worktree:refs/remotes/origin/main"],
        calls,
      }),
    );
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          repoPath: "/repo",
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        }),
      ),
    ).resolves.toEqual({ kind: "available", reference: "refs/remotes/origin/main" });
    await expect(
      Effect.runPromise(
        service.getComparisonTarget({
          repoPath: "/repo",
          workingDir: "/worktree",
          target: { branch: "@{upstream}" },
        }),
      ),
    ).resolves.toMatchObject({ kind: "unavailable", reason: expect.stringContaining("detached") });
    expect(calls).toContain("referenceExists:/worktree:refs/remotes/origin/main");
  });
  test("returns branches from the canonical repository path", async () => {
    const service = createGitService(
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
    );
    await expect(Effect.runPromise(service.getBranches({ repoPath: "/repo" }))).resolves.toEqual([
      { name: "main", isCurrent: true, isRemote: false },
      { name: "origin/main", isCurrent: false, isRemote: true },
    ]);
  });
  test("uses an authorized linked worktree for current branch reads", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(service.getCurrentBranch({ repoPath: "/repo", workingDir: "/worktree" })),
    ).resolves.toEqual({
      name: "feature/electron",
      detached: false,
      revision: "abc123",
    });
  });
  test("returns file statuses from the canonical repository path", async () => {
    const service = createGitService(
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
    );
    await expect(Effect.runPromise(service.getStatus({ repoPath: "/repo" }))).resolves.toEqual([
      { path: "src/main.ts", status: "modified", staged: false },
      { path: "src/new.ts", status: "added", staged: true },
    ]);
  });
  test("rejects a working directory outside the authorized repository", async () => {
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: {
          "/repo": "/canonical/repo",
          "/outside": "/canonical/outside",
        },
        gitRepositories: ["/canonical/repo", "/canonical/outside"],
      }),
    );
    await expect(
      Effect.runPromise(service.getStatus({ repoPath: "/repo", workingDir: "/outside" })),
    ).rejects.toThrow(
      "working_dir is not within authorized repository or linked worktrees: /outside",
    );
  });
  test("rejects a checkout that shares the repository but is no longer a registered worktree", async () => {
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo", "/stale": "/canonical/stale" },
        gitRepositories: ["/canonical/repo", "/canonical/stale"],
        linkedWorktrees: { "/canonical/stale": "/canonical/repo" },
        unregisteredWorktrees: ["/canonical/stale"],
        statuses: { "/canonical/stale": [] },
      }),
    );
    await expect(
      Effect.runPromise(service.getStatus({ repoPath: "/repo", workingDir: "/stale" })),
    ).rejects.toThrow(
      "working_dir is in a checkout that Git no longer lists as a worktree of the repository: /stale. If you moved this worktree, run git worktree repair in it and retry.",
    );
  });
  test("reads a directory inside the repository checkout without worktree checks", async () => {
    const statuses: FileStatus[] = [{ path: "a.ts", status: "modified", staged: false }];
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo", "/repo/src": "/canonical/repo/src" },
        repositoryRoots: { "/canonical/repo/src": "/canonical/repo" },
        gitRepositories: ["/canonical/repo", "/canonical/repo/src"],
        statuses: { "/canonical/repo/src": statuses },
      }),
    );
    await expect(
      Effect.runPromise(service.getStatus({ repoPath: "/repo", workingDir: "/repo/src" })),
    ).resolves.toEqual(statuses);
  });
  test("reads a directory inside a registered worktree at the requested directory", async () => {
    const statuses: FileStatus[] = [{ path: "src/a.ts", status: "modified", staged: false }];
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(service.getStatus({ repoPath: "/repo", workingDir: "/worktree/src" })),
    ).resolves.toEqual(statuses);
  });
  test("returns commits ahead and behind from an authorized worktree", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.commitsAheadBehind({
          repoPath: "/repo",
          targetBranch: "origin/main",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({ ahead: 3, behind: 2 });
  });
  test("switches a repository branch", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.switchBranch({
          repoPath: "/repo",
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
    const service = createGitService(
      createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        switchedBranches: {
          "/canonical/repo|feature/new|true": {
            name: "feature/new",
            detached: false,
          },
        },
      }),
    );
    await expect(
      Effect.runPromise(
        service.switchBranch({
          repoPath: "/repo",
          branch: "feature/new",
          create: true,
        }),
      ),
    ).resolves.toEqual({
      name: "feature/new",
      detached: false,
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
    const service = createGitService({ gitPort, remoteFetch: createRemoteFetchService(gitPort) });
    const fetch = (force: boolean) =>
      Effect.runPromise(
        service.fetchRemote({
          repoPath: "/repo",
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
    const service = createGitService({ gitPort, remoteFetch: createRemoteFetchService(gitPort) });
    await expect(
      Effect.runPromise(
        service.fetchRemote({ repoPath: "/repo", targetBranch: "main", force: true }),
      ),
    ).resolves.toEqual({
      outcome: "skipped_no_remote",
      output:
        "Skipped git fetch because no applicable remote is configured for this repo or branch.",
    });
  });
  test("pulls an authorized worktree branch", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.pullBranch({
          repoPath: "/repo",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      outcome: "pulled",
      output: "Fast-forward",
    });
  });
  test("commits all changes in an authorized worktree", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.commitAll({
          repoPath: "/repo",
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
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.pushBranch({
          repoPath: "/repo",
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
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.rebaseBranch({
          repoPath: "/repo",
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
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.rebaseAbort({
          repoPath: "/repo",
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
          repoPath: "/repo",
          operation: "direct_merge_squash",
          workingDir: "/worktree",
        }),
      ),
    ).resolves.toEqual({
      output: "HEAD is now at abc123 feature",
    });
  });
  test("creates a worktree and copies configured paths", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig: createFakeSettingsConfig(createConfig()),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    await expect(
      Effect.runPromise(
        service.createWorktree({
          repoPath: "/repo",
          worktreePath: "/worktrees/repo-task",
          branch: "feature/task",
          createBranch: true,
        }),
      ),
    ).resolves.toEqual({
      branch: "feature/task",
      worktreePath: "/worktrees/repo-task",
    });
    expect(calls).toEqual([
      "createWorktree:/canonical/repo|/worktrees/repo-task|feature/task|true",
      "copyConfiguredPaths:/canonical/repo|/worktrees/repo-task|.env",
    ]);
  });
  test("rejects dot segments before creating a worktree", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({ calls }),
      settingsConfig: createFakeSettingsConfig(createConfig()),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    await expect(
      Effect.runPromise(
        service.createWorktree({
          repoPath: "/repo",
          worktreePath: "/worktrees/link/./repo-task",
          branch: "feature/task",
          createBranch: true,
        }),
      ),
    ).rejects.toThrow("worktree path cannot contain '.' or '..' segments");
    expect(calls).toEqual([]);
  });
  test("fails create worktree through the Effect channel when settings config is missing", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.createWorktree({
          repoPath: "/repo",
          worktreePath: "/worktrees/repo-task",
          branch: "feature/task",
          createBranch: true,
        }),
      ),
    );
    expect(error).toBeInstanceOf(HostDependencyError);
    expect(error).toMatchObject({ dependency: "settingsConfig" });
    expect(calls).toEqual([]);
  });
  test("fails create worktree through the Effect channel when worktree files are missing", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig: createFakeSettingsConfig(createConfig()),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.createWorktree({
          repoPath: "/repo",
          worktreePath: "/worktrees/repo-task",
          branch: "feature/task",
          createBranch: true,
        }),
      ),
    );
    expect(error).toBeInstanceOf(HostDependencyError);
    expect(error).toMatchObject({ dependency: "worktreeFiles" });
    expect(calls).toEqual([]);
  });
  test("fails create worktree through the Effect channel when workspace config is missing", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig: createFakeSettingsConfig(globalConfigSchema.parse({ version: 4 })),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.createWorktree({
          repoPath: "/repo",
          worktreePath: "/worktrees/repo-task",
          branch: "feature/task",
          createBranch: true,
        }),
      ),
    );
    expect(error).toBeInstanceOf(HostValidationError);
    expect(error.message).toBe(
      "Repository is not registered in OpenDucktor settings: /canonical/repo",
    );
    expect(calls).toEqual([]);
  });
  test("removes a worktree when an unrelated registered repository is missing", async () => {
    const calls: string[] = [];
    const config = createConfig();
    config.workspaces = {
      missing: { ...config.workspaces.repo!, workspaceId: "missing", repoPath: "/missing" },
      ...config.workspaces,
    };
    const settingsConfig = createFakeSettingsConfig(config);
    settingsConfig.canonicalizePath = (path) =>
      path === "/missing"
        ? Effect.fail(
            new HostOperationError({ operation: "realpath", message: "ENOENT: /missing" }),
          )
        : Effect.succeed(path);
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig,
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    const result = await Effect.runPromise(
      service.removeWorktree({
        repoPath: "/repo",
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
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig: createFakeSettingsConfig(createConfig()),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });

    await expect(
      Effect.runPromise(
        service.removeWorktree({
          repoPath: "/repo",
          worktreePath: "/outside/recreated-data",
          force: true,
        }),
      ),
    ).rejects.toThrow("outside managed roots");
    expect(calls).toEqual([]);
  });
  test("fails remove worktree through the Effect channel when settings config is missing", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      worktreeFiles: createFakeWorktreeFiles(calls),
      repositoryFiles: createRepositoryFilesAdapter(),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.removeWorktree({
          repoPath: "/repo",
          worktreePath: "/managed/repo/task-1",
          force: true,
        }),
      ),
    );
    expect(error).toBeInstanceOf(HostDependencyError);
    expect(error).toMatchObject({ dependency: "settingsConfig" });
    expect(calls).toEqual([]);
  });
  test("fails remove worktree through the Effect channel when worktree files are missing", async () => {
    const calls: string[] = [];
    const service = createGitService({
      gitPort: createFakeGitPort({
        canonicalPaths: { "/repo": "/canonical/repo" },
        gitRepositories: ["/canonical/repo"],
        calls,
      }),
      settingsConfig: createFakeSettingsConfig(createConfig()),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        service.removeWorktree({
          repoPath: "/repo",
          worktreePath: "/managed/repo/task-1",
          force: true,
        }),
      ),
    );
    expect(error).toBeInstanceOf(HostDependencyError);
    expect(error).toMatchObject({ dependency: "worktreeFiles" });
    expect(calls).toEqual([]);
  });
  test("returns file diffs from an authorized worktree", async () => {
    const service = createGitService(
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
    );
    await expect(
      Effect.runPromise(
        service.getDiff({
          repoPath: "/repo",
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
    const service = createGitService(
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
    );
    const status = await Effect.runPromise(
      service.getWorktreeStatus({
        repoPath: "/repo",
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
