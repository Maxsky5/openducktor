import type { WorkspaceRecord } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import { PATH_READ_CONCURRENCY, type WorkspaceRoots } from "./workspace-checkout-roots";
import {
  type CheckoutCoverage,
  type ProcessCheckoutDependencies,
  type ProcessRead,
  readCheckoutCoverage,
} from "./workspace-process-checkouts";

type CachedWorkspaceIdentity = {
  workspaceId: string;
  repoPath: string | null;
  worktreeBasePath: string | null;
};

type CachedCoverageEntry = {
  catalogRevision: number;
  workspaces: readonly CachedWorkspaceIdentity[];
  readAt: number;
  coverage: CheckoutCoverage;
};

type CachedWorkspaceRoots = {
  repoPath: string | null;
  readAt: number;
  roots: WorkspaceRoots | null;
};

/**
 * Reuses checkout coverage and Git roots across list reads for `maxAgeMs`. A read of partial
 * coverage first checks each failure again, so a repaired worktree shows in the next read. One
 * broken worktree thus does not make each poll check the path of every task. `invalidate()`
 * clears both caches.
 */
export type CheckoutCoverageReuse = {
  read: (
    dependencies: ProcessCheckoutDependencies,
    catalogRevision: number,
    workspaces: readonly WorkspaceRecord[],
    read: ProcessRead,
  ) => Effect.Effect<CheckoutCoverage, HostError | TaskStoreError>;
  invalidate: () => void;
};

const matchesCachedCatalog = (
  entry: CachedCoverageEntry,
  catalogRevision: number,
  workspaces: readonly WorkspaceRecord[],
): boolean => {
  if (entry.catalogRevision !== catalogRevision || entry.workspaces.length !== workspaces.length) {
    return false;
  }
  return entry.workspaces.every((cached, index) => {
    const current = workspaces[index];
    return (
      current !== undefined &&
      cached.workspaceId === current.workspaceId &&
      cached.repoPath === (current.checkout?.repoPath ?? null) &&
      cached.worktreeBasePath === (current.checkout?.effectiveWorktreeBasePath ?? null)
    );
  });
};

const failsAsBefore = (coverage: CheckoutCoverage, read: ProcessRead): Effect.Effect<boolean> =>
  Effect.forEach(coverage.failureChecks, (check) => check(read), {
    concurrency: PATH_READ_CONCURRENCY,
  }).pipe(Effect.map((checks) => checks.every(Boolean)));

export const createCheckoutCoverageReuse = (
  maxAgeMs: number,
  now: () => number = Date.now,
): CheckoutCoverageReuse => {
  let cachedCoverage: CachedCoverageEntry | null = null;
  const rootsByWorkspace = new Map<string, CachedWorkspaceRoots>();
  let generation = 0;

  return {
    read: (dependencies, catalogRevision, workspaces, read) =>
      Effect.gen(function* () {
        const startedAt = now();
        const readGeneration = generation;
        let oldestReadAt = startedAt;
        const reusedRead: ProcessRead = {
          ...read,
          readRoots: (workspace) =>
            Effect.suspend(() => {
              const repoPath = workspace.checkout?.repoPath ?? null;
              const cachedRoots = rootsByWorkspace.get(workspace.workspaceId);
              if (cachedRoots?.repoPath === repoPath && startedAt - cachedRoots.readAt < maxAgeMs) {
                oldestReadAt = Math.min(oldestReadAt, cachedRoots.readAt);
                return Effect.succeed(cachedRoots.roots);
              }
              return read.readRoots(workspace).pipe(
                Effect.tap((roots) =>
                  Effect.sync(() => {
                    if (generation !== readGeneration) return;
                    rootsByWorkspace.set(workspace.workspaceId, {
                      repoPath,
                      readAt: startedAt,
                      roots,
                    });
                  }),
                ),
              );
            }),
        };
        const cached = cachedCoverage;
        if (
          cached !== null &&
          startedAt - cached.readAt < maxAgeMs &&
          matchesCachedCatalog(cached, catalogRevision, workspaces) &&
          (yield* failsAsBefore(cached.coverage, reusedRead))
        ) {
          return cached.coverage;
        }
        const coverage = yield* readCheckoutCoverage(dependencies, workspaces, reusedRead);
        if (generation === readGeneration) {
          cachedCoverage = {
            catalogRevision,
            workspaces: workspaces.map((workspace) => ({
              workspaceId: workspace.workspaceId,
              repoPath: workspace.checkout?.repoPath ?? null,
              worktreeBasePath: workspace.checkout?.effectiveWorktreeBasePath ?? null,
            })),
            readAt: oldestReadAt,
            coverage,
          };
        }
        return coverage;
      }),
    invalidate: () => {
      generation += 1;
      cachedCoverage = null;
      rootsByWorkspace.clear();
    },
  };
};
