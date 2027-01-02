import {
  checkoutForRunner,
  isNoProjectWorkspace,
  jsonValuesEqual,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceRoots } from "./workspace-checkout-roots";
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
  /** The session folders of the read, so the processes of a new session show at once. */
  sessionFolders: readonly string[];
  readAt: number;
  coverage: CheckoutCoverage;
};

type CachedWorkspaceRoots = {
  repoPath: string | null;
  readAt: number;
  roots: WorkspaceRoots | null;
};

/**
 * Reuses checkout coverage and Git roots across list reads for `maxAgeMs`. Clean coverage skips
 * the full coverage pass; partial reads still reuse Git roots so stale worktree registrations do
 * not spawn Git processes on every poll. `invalidate()` clears both caches.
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
      cached.repoPath === (checkoutForRunner(current)?.repoPath ?? null) &&
      cached.worktreeBasePath === (checkoutForRunner(current)?.effectiveWorktreeBasePath ?? null)
    );
  });
};

export const createCheckoutCoverageReuse = (maxAgeMs: number): CheckoutCoverageReuse => {
  let cachedCoverage: CachedCoverageEntry | null = null;
  const rootsByWorkspace = new Map<string, CachedWorkspaceRoots>();
  let generation = 0;

  return {
    read: (dependencies, catalogRevision, workspaces, read) =>
      Effect.gen(function* () {
        const sessionFolders = workspaces.some((row) => isNoProjectWorkspace(row.workspaceId))
          ? yield* dependencies.sessionFolders.listFolders()
          : [];
        const startedAt = Date.now();
        const readGeneration = generation;
        if (
          cachedCoverage !== null &&
          startedAt - cachedCoverage.readAt < maxAgeMs &&
          cachedCoverage.coverage.issues.length === 0 &&
          matchesCachedCatalog(cachedCoverage, catalogRevision, workspaces) &&
          jsonValuesEqual(cachedCoverage.sessionFolders, sessionFolders)
        ) {
          return cachedCoverage.coverage;
        }
        const reusedRead: ProcessRead = {
          ...read,
          readRoots: (workspace) => {
            const repoPath = checkoutForRunner(workspace)?.repoPath ?? null;
            const cachedRoots = rootsByWorkspace.get(workspace.workspaceId);
            const rootReadAt = Date.now();
            if (cachedRoots?.repoPath === repoPath && rootReadAt - cachedRoots.readAt < maxAgeMs) {
              return Effect.succeed(cachedRoots.roots);
            }
            return read.readRoots(workspace).pipe(
              Effect.tap((roots) =>
                Effect.sync(() => {
                  if (generation !== readGeneration) return;
                  rootsByWorkspace.set(workspace.workspaceId, {
                    repoPath,
                    readAt: rootReadAt,
                    roots,
                  });
                }),
              ),
            );
          },
        };
        return yield* readCheckoutCoverage(
          dependencies,
          workspaces,
          reusedRead,
          sessionFolders,
        ).pipe(
          Effect.tap((coverage) =>
            Effect.sync(() => {
              if (generation !== readGeneration) return;
              cachedCoverage =
                coverage.issues.length === 0
                  ? {
                      catalogRevision,
                      workspaces: workspaces.map((workspace) => ({
                        workspaceId: workspace.workspaceId,
                        repoPath: checkoutForRunner(workspace)?.repoPath ?? null,
                        worktreeBasePath:
                          checkoutForRunner(workspace)?.effectiveWorktreeBasePath ?? null,
                      })),
                      sessionFolders,
                      readAt: startedAt,
                      coverage,
                    }
                  : null;
            }),
          ),
        );
      }),
    invalidate: () => {
      generation += 1;
      cachedCoverage = null;
      rootsByWorkspace.clear();
    },
  };
};
