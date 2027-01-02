import {
  checkoutForRunner,
  isNoProjectWorkspace,
  type GitReadContext,
  type RepoConfig,
  type WorkspaceCheckoutOwner,
  type WorkspaceProcessGroup,
  type WorkspaceProcessIssue,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { chatOwner } from "../workspaces/workspace-session-worktree-owners";
import type { HostError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";
import type { MachineSessionFoldersPort } from "../../ports/session-folders-port";
import type { CheckoutSettingsReads } from "../../ports/settings-config-port";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type {
  TaskOwnershipReader,
  TaskStoreError,
  TaskWorktreeDirectories,
} from "../../ports/task-repository-ports";
import type {
  WorkspaceSessionStorePort,
  WorktreeOwnershipChat,
} from "../../ports/workspace-session-store-port";
import { ownsTaskBranch } from "../tasks/support/task-branch-ownership";
import { createGitEntryWalk, type GitEntryWalk } from "./git-entry-walk";
import { keyContains, pathKey } from "./process-path-keys";
import {
  type CheckoutRootDependencies,
  type ListedRoot,
  PATH_READ_CONCURRENCY,
  createPathResolver,
  type PathResolver,
  readWorkspaceRoots,
  unreadablePathIssue,
  type WorkspaceRoots,
} from "./workspace-checkout-roots";

export type ProcessCheckoutDependencies = CheckoutRootDependencies & {
  git: Pick<MachineGitPort, "confirmWorktree" | "hasGitEntry">;
  /** The saved settings with the checkouts of this runner. */
  settingsConfig: Pick<CheckoutSettingsReads, "readConfig">;
  /** The worktree folders of this runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedBase" | "taskWorktree">;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  /** The branch claims of the tasks, in the runner store. */
  branchClaims: Pick<TaskBranchClaimsPort, "list">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership">;
  sessionFolders: Pick<MachineSessionFoldersPort, "listFolders">;
};

/**
 * One checkout whose processes the Processes view shows. Git confirmed it in this read. A session
 * folder also counts as one, and it holds the repositories that a user created in it.
 */
export type CoveredCheckout = {
  workspaceId: string;
  workspaceName: string;
  /** The canonical checkout root. */
  checkoutPath: string;
  /** The platform comparison key of `checkoutPath`. */
  key: string;
  kind: WorkspaceProcessGroup["kind"];
  owners: WorkspaceCheckoutOwner[];
};

type CoverageRoot = { key: string; checkout: CoveredCheckout | null };

/**
 * The covered checkouts and every other root that Git lists for the covered repositories. A root
 * without a checkout is a boundary: Git decides the checkout of a process below it.
 */
export type CheckoutCoverage = {
  checkouts: CoveredCheckout[];
  roots: readonly CoverageRoot[];
  issues: WorkspaceProcessIssue[];
};

/** The helpers of one read. They read each path and folder once. */
export type ProcessRead = {
  context: GitReadContext;
  resolvePath: PathResolver;
  walkGitEntries: GitEntryWalk;
  /** The Git roots of a workspace, or null when its repository folder no longer exists. */
  readRoots: (workspace: WorkspaceRecord) => Effect.Effect<WorkspaceRoots | null, HostError>;
};

export const createProcessRead = (
  dependencies: ProcessCheckoutDependencies,
  refreshId: string,
): ProcessRead => {
  const context = { refreshId };
  const resolvePath = createPathResolver(dependencies);
  return {
    context,
    resolvePath,
    walkGitEntries: createGitEntryWalk(dependencies),
    readRoots: (workspace) => readWorkspaceRoots(dependencies, workspace, context, resolvePath),
  };
};

/** A task that can own a worktree, with the branches that its worktree setup created. */
type TaskLink = TaskWorktreeDirectories & { branchClaims: readonly string[] };

type WorkspaceLinks = {
  repoConfig: RepoConfig | undefined;
  tasks: readonly TaskLink[];
  sessions: readonly WorktreeOwnershipChat[];
};

type LinkedRoot = ListedRoot & { owners: WorkspaceCheckoutOwner[] };

const readIssue = (
  workspace: WorkspaceRecord,
  cause: { message: string },
): WorkspaceProcessIssue => ({
  message: `OpenDucktor cannot read the checkouts of workspace ${workspace.workspaceName}. ${cause.message}`,
  nextAction: "Check that the repository exists and Git can read it, then refresh.",
});

/** The deepest root that holds the key. */
const deepestRoot = <Root extends { key: string }>(
  roots: readonly Root[],
  key: string,
): Root | null => {
  let found: Root | null = null;
  for (const root of roots) {
    if (!keyContains(root.key, key)) continue;
    if (!found || root.key.length > found.key.length) found = root;
  }
  return found;
};

/**
 * Links the tasks and Workspace Sessions of one workspace to its listed roots: by the managed
 * worktree path of a task, by a saved session directory, and by the branch of a task.
 */
const linkOwners = (
  dependencies: ProcessCheckoutDependencies,
  read: ProcessRead,
  listed: WorkspaceRoots,
  links: WorkspaceLinks,
) =>
  Effect.gen(function* () {
    const { worktreeBases } = dependencies;
    const keyOf = (path: string) => pathKey(path, dependencies.pathPlatform);
    const { workspace } = listed;
    const { repoConfig } = links;
    const issues: WorkspaceProcessIssue[] = [];
    const roots: LinkedRoot[] = listed.worktrees.map((root) => ({ ...root, owners: [] }));
    const isTaskBranch = (branch: string | null, task: TaskLink) =>
      repoConfig !== undefined &&
      branch !== null &&
      ownsTaskBranch(repoConfig.branchPrefix, task, branch);

    // Links a saved path to the listed root whose checkout holds it.
    const linkPath = (path: string) =>
      Effect.gen(function* () {
        const resolved = yield* read.resolvePath(path);
        if (resolved.kind === "failed") issues.push(unreadablePathIssue(path, resolved.message));
        if (resolved.kind !== "path") return null;
        const key = keyOf(resolved.path);
        const root = deepestRoot(roots, key);
        if (!root || root.key === key) return root;
        // A `.git` entry between the path and the root starts another checkout.
        const nested = yield* read.walkGitEntries(resolved.path, root.key);
        if (nested === "unknown")
          issues.push({
            message: `OpenDucktor cannot read the folders of ${path}, so its worktree link is unknown.`,
            nextAction: "Give this account access to the folder, then refresh.",
          });
        return nested === false ? root : null;
      });

    issues.push(...listed.unreadable);
    const managedBase = repoConfig
      ? worktreeBases.managedBase({
          workspaceId: repoConfig.workspaceId,
          worktreeBasePath: checkoutForRunner(repoConfig)?.worktreeBasePath,
        })
      : null;
    const taskRoots = yield* Effect.forEach(
      links.tasks,
      (task) =>
        Effect.gen(function* () {
          const linked = new Set<LinkedRoot>();
          if (managedBase !== null) {
            const managedPath = worktreeBases.taskWorktree(managedBase, task.taskId);
            const managed = yield* linkPath(managedPath);
            if (managed) linked.add(managed);
          }
          for (const directory of task.sessionDirectories) {
            const root = yield* linkPath(directory);
            if (root) linked.add(root);
          }
          for (const root of roots) if (isTaskBranch(root.branch, task)) linked.add(root);
          return linked;
        }),
      { concurrency: PATH_READ_CONCURRENCY },
    );
    links.tasks.forEach((task, index) => {
      for (const root of taskRoots[index] ?? [])
        root.owners.push({
          kind: "task",
          workspaceId: workspace.workspaceId,
          taskId: task.taskId,
          title: task.title,
        });
    });
    const sessionRoots = yield* Effect.forEach(
      links.sessions,
      (session) => linkPath(session.workingDirectory),
      { concurrency: PATH_READ_CONCURRENCY },
    );
    links.sessions.forEach((session, index) => {
      sessionRoots[index]?.owners.push(sessionOwner(session));
    });
    return { roots, issues };
  });

const sessionOwner = (session: WorktreeOwnershipChat) => ({
  kind: "workspace_session" as const,
  ...chatOwner(session),
});

/** The covered checkouts of one workspace: its repository and each confirmed linked root. */
const coverWorkspace = (
  dependencies: ProcessCheckoutDependencies,
  read: ProcessRead,
  listed: WorkspaceRoots,
  links: WorkspaceLinks,
): Effect.Effect<CheckoutCoverage> =>
  Effect.gen(function* () {
    const { workspace } = listed;
    const keyOf = (path: string) => pathKey(path, dependencies.pathPlatform);
    const { roots, issues } = yield* linkOwners(dependencies, read, listed, links);
    const linkedRoots = roots.filter((root) => root.owners.length > 0);
    const confirmed = yield* Effect.forEach(
      linkedRoots,
      (root) => dependencies.git.confirmWorktree(root.path, listed.commonDirectory),
      { concurrency: PATH_READ_CONCURRENCY },
    );
    const confirmedRoots = new Set<LinkedRoot>();
    linkedRoots.forEach((root, index) => {
      const confirmation = confirmed[index];
      if (confirmation?.kind === "confirmed") {
        confirmedRoots.add(root);
        return;
      }
      issues.push(
        confirmation?.kind === "unreadable"
          ? {
              message: `OpenDucktor cannot read the Git files of ${root.path}, so its processes are hidden. ${confirmation.message}`,
              nextAction:
                "Check that this account can read the worktree and that `git status` works in it, then refresh.",
            }
          : {
              message: `Git does not confirm ${root.path} as a worktree of workspace ${workspace.workspaceName}, so its processes are hidden.`,
              nextAction: "Restore or remove the worktree, then refresh.",
            },
      );
    });
    const repository: CoveredCheckout = {
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.workspaceName,
      checkoutPath: listed.repoPath,
      key: keyOf(listed.repoPath),
      kind: "repository",
      owners: [],
    };
    const checkouts = [repository];
    const coverageRoots: CoverageRoot[] = [{ key: repository.key, checkout: repository }];
    for (const root of [...roots].sort((left, right) => left.key.localeCompare(right.key))) {
      // A root without a confirmed link stays a boundary, so Git decides its processes.
      const checkout: CoveredCheckout | null = confirmedRoots.has(root)
        ? {
            workspaceId: workspace.workspaceId,
            workspaceName: workspace.workspaceName,
            checkoutPath: root.path,
            key: root.key,
            kind: "worktree",
            owners: root.owners,
          }
        : null;
      if (checkout) checkouts.push(checkout);
      coverageRoots.push({ key: root.key, checkout });
    }
    return { checkouts, roots: coverageRoots, issues: [...listed.issues, ...issues] };
  });

/** The covered folders of No project: each existing session folder with a saved session. */
const coverSessionFolders = (
  dependencies: ProcessCheckoutDependencies,
  workspace: WorkspaceRecord,
  folders: readonly string[],
): Effect.Effect<CheckoutCoverage, TaskStoreError> =>
  Effect.gen(function* () {
    const keyOf = (path: string) => pathKey(path, dependencies.pathPlatform);
    const { workspaceId, workspaceName } = workspace;
    const sessions = yield* dependencies.workspaceSessions.listForWorktreeOwnership({
      workspaces: [{ workspaceId }],
    });
    const sessionsByFolder = Map.groupBy(sessions, (session) => keyOf(session.workingDirectory));
    const checkouts = folders.flatMap((checkoutPath): CoveredCheckout[] => {
      const key = keyOf(checkoutPath);
      const owners = (sessionsByFolder.get(key) ?? []).map(sessionOwner);
      if (owners.length === 0) return [];
      return [{ workspaceId, workspaceName, checkoutPath, key, kind: "session_folder", owners }];
    });
    return {
      checkouts,
      roots: checkouts.map((checkout) => ({ key: checkout.key, checkout })),
      issues: [],
    };
  });

/**
 * Reads the checkouts of the workspaces and their task and Workspace Session links. Closed tasks
 * and archived sessions keep their links while their worktree exists. Git must confirm each
 * linked worktree as a checkout of its repository, so a stale registration covers nothing.
 */
export const readCheckoutCoverage = (
  dependencies: ProcessCheckoutDependencies,
  workspaces: readonly WorkspaceRecord[],
  read: ProcessRead,
  /** The existing session folders. The read lists them when the caller did not. */
  sessionFolders?: readonly string[],
): Effect.Effect<CheckoutCoverage, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const noProject = workspaces.find((row) => isNoProjectWorkspace(row.workspaceId));
    const repositories = workspaces.filter((row) => row !== noProject);
    const readFolders = Effect.gen(function* () {
      if (!noProject) return EMPTY_COVERAGE;
      const folders = sessionFolders ?? (yield* dependencies.sessionFolders.listFolders());
      return yield* coverSessionFolders(dependencies, noProject, folders);
    });
    const [checkouts, folders] = yield* Effect.all(
      [readRepositoryCoverage(dependencies, repositories, read), readFolders],
      { concurrency: 2 },
    );
    return {
      checkouts: [...checkouts.checkouts, ...folders.checkouts],
      roots: [...checkouts.roots, ...folders.roots],
      issues: checkouts.issues,
    };
  });

const EMPTY_COVERAGE: CheckoutCoverage = { checkouts: [], roots: [], issues: [] };

const readRepositoryCoverage = (
  dependencies: ProcessCheckoutDependencies,
  workspaces: readonly WorkspaceRecord[],
  read: ProcessRead,
): Effect.Effect<CheckoutCoverage, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    if (workspaces.length === 0) return EMPTY_COVERAGE;
    const scopes = workspaces.map((workspace) => ({ workspaceId: workspace.workspaceId }));
    // The Git reads and the stored links load at once. The Git reads keep catalog order for
    // shared checkouts.
    const [reads, config, tasks, sessions, claims] = yield* Effect.all(
      [
        Effect.forEach(
          workspaces,
          (workspace) =>
            read.readRoots(workspace).pipe(
              Effect.mapError((failure) => readIssue(workspace, failure)),
              Effect.result,
            ),
          { concurrency: 4 },
        ),
        dependencies.settingsConfig.readConfig(scopes.map((scope) => scope.workspaceId)),
        dependencies.taskOwnership.listTaskDirectoriesForWorktreeOwnership({ workspaces: scopes }),
        dependencies.workspaceSessions.listForWorktreeOwnership({ workspaces: scopes }),
        Effect.forEach(scopes, (scope) => dependencies.branchClaims.list(scope), {
          concurrency: 4,
        }),
      ],
      { concurrency: 4 },
    );
    const issues: WorkspaceProcessIssue[] = [];
    const readable: WorkspaceRoots[] = [];
    for (const entry of reads) {
      if (entry._tag === "Failure") issues.push(entry.failure);
      else if (entry.success !== null) readable.push(entry.success);
    }
    const covered = yield* Effect.forEach(
      readable,
      (roots) => {
        const { workspaceId } = roots.workspace;
        const workspaceClaims = new Map(
          (claims[scopes.findIndex((scope) => scope.workspaceId === workspaceId)] ?? []).map(
            (entry) => [entry.taskId, entry.branchClaims],
          ),
        );
        return coverWorkspace(dependencies, read, roots, {
          repoConfig: config.workspaces[workspaceId],
          tasks: tasks
            .filter((task) => task.workspaceId === workspaceId)
            .map((task) => ({ ...task, branchClaims: workspaceClaims.get(task.taskId) ?? [] })),
          sessions: sessions.filter((session) => session.workspaceId === workspaceId),
        });
      },
      { concurrency: 4 },
    );
    return mergeSharedCheckouts({
      checkouts: covered.flatMap((entry) => entry.checkouts),
      roots: covered.flatMap((entry) => entry.roots),
      issues: [...issues, ...covered.flatMap((entry) => entry.issues)],
    });
  });

/**
 * Keeps one group for a checkout that several workspaces link. The workspace that uses it as its
 * repository checkout keeps it, or else the first linked workspace in catalog order.
 */
const mergeSharedCheckouts = (coverage: CheckoutCoverage): CheckoutCoverage => {
  const kept = new Map<string, CoveredCheckout>();
  for (const checkout of coverage.checkouts) {
    const existing = kept.get(checkout.key);
    if (!existing) {
      kept.set(checkout.key, checkout);
      continue;
    }
    const [first, second] =
      checkout.kind === "repository" && existing.kind !== "repository"
        ? [checkout, existing]
        : [existing, checkout];
    kept.set(checkout.key, { ...first, owners: [...first.owners, ...second.owners] });
  }
  const roots = new Map(coverage.roots.map((root) => [root.key, kept.get(root.key) ?? null]));
  return {
    checkouts: [...kept.values()],
    roots: [...roots].map(([key, checkout]) => ({ key, checkout })),
    issues: coverage.issues,
  };
};

/** The key of the parent folder, or null at the file system root. Keys use `/` on every system. */
const parentKey = (key: string): string | null => {
  const index = key.lastIndexOf("/");
  if (index === -1 || key === "/" || /^[A-Z]:\/$/.test(key)) return null;
  const parent = key.slice(0, index);
  if (parent === "") return "/";
  // A Windows drive root keeps its separator, as `pathKey` writes it.
  return /^[A-Z]:$/.test(parent) ? `${parent}/` : parent;
};

const rootIndexes = new WeakMap<CheckoutCoverage, ReadonlyMap<string, CoverageRoot>>();

/**
 * The deepest listed root that holds a key, or null when no covered repository holds it. A read
 * looks up each process of the machine, so the lookup climbs the parent folders of the key in an
 * index instead of comparing the key with every root.
 */
export const findCheckoutRoot = (coverage: CheckoutCoverage, key: string): CoverageRoot | null => {
  let index = rootIndexes.get(coverage);
  if (!index) {
    index = new Map(coverage.roots.map((root) => [root.key, root]));
    rootIndexes.set(coverage, index);
  }
  for (let current: string | null = key; current !== null; current = parentKey(current)) {
    const root = index.get(current);
    if (root) return root;
  }
  return null;
};
