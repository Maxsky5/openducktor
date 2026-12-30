import { missingCheckout } from "../../../domain/workspace-checkout";
import { createSerialGate } from "../../../effect/serial-gate";
import { Effect, Fiber, Result } from "effect";
import {
  type HostError,
  HostOperationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type { GitPortError, MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type {
  ReferenceRead,
  RestoredWorktreeSetup,
  TaskWorktreeSetup,
  WorkspaceWorktreeSetup,
  WorktreeStartPort,
} from "../../../ports/worktree-start-port";
import type { WorktreeActionRun, WorktreeActionRunner } from "../../actions/worktree-action-runner";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";
import { verifyRemoteFetchCoverage } from "../../git/worktree-target-errors";
import { readBranchRefNames } from "../../naming/branch-naming";
import { prepareTaskWorktree, rollbackTaskWorktree } from "../tasks/task-worktree-preparation";
import { validateExistingGitTaskWorktree } from "../../tasks/support/task-worktree-start";
import {
  resolveUniqueManagedWorktreeName,
  validateWorktreeBranch,
} from "../../workspaces/workspace-session-target-planning";
import {
  prepareWorkspaceWorktree,
  restoreWorkspaceWorktree,
  rollbackRestoredWorkspaceWorktree,
  rollbackWorkspaceWorktree,
} from "../workspaces/workspace-session-worktree-preparation";
import { requireTaskWorktreeTarget, resolveTaskSessionTarget } from "../tasks/task-session-target";
import type { WorktreeLocations } from "../worktrees/worktree-locations";

/** The machine ports of the worktree starts. */
export type WorktreeStartMachinePorts = {
  git: MachineGitPort;
  /** Shared non-interactive remote fetch service of the runner. */
  remoteFetch: RunnerRemoteFetchService;
  filesystem: Pick<FilesystemPort, "exists" | "join">;
  worktreeFiles: Pick<
    MachineWorktreeFilePort,
    | "copyConfiguredPaths"
    | "ensureDirectory"
    | "pathIsWithinRoot"
    | "prepareWorktreeAliasRemoval"
    | "removePathIfPresent"
    | "countLeftoverFiles"
    | "resolvePathWithinRoot"
    | "resolveWorktreePath"
    | "resolveWorktreeRemovalPath"
  >;
  branchClaims: Pick<RunnerTaskBranchClaimsPort, "claim" | "release">;
  /** Runs the worktree-creation actions in the terminals of the runner. */
  worktreeActions: WorktreeActionRunner;
  /** Resolves the worktree folders of the workspaces of this runner. */
  locations: Pick<WorktreeLocations, "taskWorktree" | "workspaceSessionFolder">;
};

/** A preparation that created nothing, because the runner could not resolve its folder. */
const unlocatedPreparation = <Prepared>(
  failure: HostError,
): Effect.Effect<WorktreePreparation<Prepared>> =>
  Effect.succeed({ prepared: Result.fail(failure), actionResults: Effect.void });

/** Reads the existence of each reference. A failed read keeps its error for the caller. */
const readReferences = (
  git: Pick<MachineGitPort, "referenceExists">,
  repoPath: string,
  references: readonly string[],
): Effect.Effect<ReferenceRead[]> =>
  Effect.forEach(
    references,
    (reference) =>
      Effect.result(git.referenceExists(repoPath, reference)).pipe(
        Effect.map((exists) => ({ reference, exists })),
      ),
    { concurrency: "unbounded" },
  );

const UPSTREAM_TARGET_REF = "@{upstream}";

/**
 * Resolves the remote, remote source ref, and local tracking ref to force-fetch before reading
 * `references` for a new task worktree. Local targets and local `@{upstream}` branches return null
 * without touching the network.
 */
const resolveTaskFetchTarget = (
  git: Pick<MachineGitPort, "getTrackedUpstreamTarget">,
  repoPath: string,
  explicitRemote: string | null,
  references: readonly string[],
): Effect.Effect<{ remote: string; sourceRef: string; trackingRef: string } | null, GitPortError> =>
  Effect.gen(function* () {
    if (explicitRemote) {
      const [reference] = references;
      if (references.length !== 1 || reference === undefined) {
        return yield* new HostOperationError({
          operation: "worktreeStart.fetchTarget",
          message:
            references.length === 0
              ? `No target reference was supplied for remote ${explicitRemote}.`
              : `Expected a single target reference for remote ${explicitRemote}, received ${references.length}.`,
          details: { repoPath, remote: explicitRemote, references: [...references] },
        });
      }
      const branch = yield* verifyRemoteFetchCoverage(repoPath, explicitRemote, reference);
      return { remote: explicitRemote, sourceRef: `refs/heads/${branch}`, trackingRef: reference };
    }
    if (!references.includes(UPSTREAM_TARGET_REF)) {
      return null;
    }
    const upstream = yield* git.getTrackedUpstreamTarget(repoPath);
    if (!upstream.remote || upstream.remote === ".") {
      return null;
    }
    if (!upstream.reference || !upstream.mergeRef) {
      return yield* new HostOperationError({
        operation: "worktreeStart.fetchTarget",
        message: `Tracked upstream on remote ${upstream.remote} is not mapped to a remote-tracking ref.`,
        details: { repoPath, remote: upstream.remote },
      });
    }
    return {
      remote: upstream.remote,
      sourceRef: upstream.mergeRef,
      trackingRef: upstream.reference,
    };
  });

/**
 * The outcome of a worktree preparation: the prepared worktree or the failure of the preparation,
 * and the results of the worktree-creation actions that continue in their terminals after it.
 */
export type WorktreePreparation<Prepared> = {
  prepared: Result.Result<Prepared, HostError>;
  /** Completes when each action that the preparation started reported its result. */
  actionResults: Effect.Effect<void>;
};

type Input<Method extends keyof WorktreeStartPort> = Parameters<WorktreeStartPort[Method]>[0];

/**
 * The worktree starts of a runner. A preparation returns its outcome with the results of its
 * actions, so the runner can report the outcome first and the action results after it.
 */
export type MachineWorktreeStart = Omit<
  WorktreeStartPort,
  "prepareTask" | "prepareWorkspace" | "restoreWorkspace"
> & {
  inspectPlacement(input: {
    workspaceId: string;
    taskId: string;
  }): Effect.Effect<{ state: "prepared" | "absent" | "unsettled" }, HostError>;
  prepareTask(input: Input<"prepareTask">): Effect.Effect<WorktreePreparation<TaskWorktreeSetup>>;
  prepareWorkspace(
    input: Input<"prepareWorkspace">,
  ): Effect.Effect<WorktreePreparation<WorkspaceWorktreeSetup>>;
  restoreWorkspace(
    input: Input<"restoreWorkspace">,
  ): Effect.Effect<WorktreePreparation<RestoredWorktreeSetup>>;
  /**
   * Interrupts each preparation that has no outcome, and completes when each one rolled back. The
   * runner calls it at its stop, before it stops its terminals.
   */
  stopPreparations(): Effect.Effect<void>;
};

/**
 * The worktree starts over the machine ports of a runner. The runner runs them for its operations,
 * and unit tests run them over their test doubles.
 */
export const createWorktreeStart = (ports: WorktreeStartMachinePorts): MachineWorktreeStart => {
  const { git, remoteFetch, filesystem, worktreeFiles, locations } = ports;
  const taskPreparations = createSerialGate();
  const placementKey = ({ workspaceId, taskId }: { workspaceId: string; taskId: string }) =>
    JSON.stringify([workspaceId, taskId]);
  /** The fibers of the preparations without an outcome. */
  const preparing = new Set<Fiber.Fiber<unknown, unknown>>();
  /**
   * Runs one preparation with a new action run for its worktree. An interruption of the caller
   * interrupts the preparation and waits until it rolled back.
   */
  const prepare = <Prepared>(
    target: {
      worktreePath: string;
      branch: string;
      environment?: Readonly<Record<string, string>> | undefined;
    },
    setup: (actionRun: WorktreeActionRun) => Effect.Effect<Prepared, HostError>,
  ): Effect.Effect<WorktreePreparation<Prepared>> =>
    Effect.gen(function* () {
      const actionRun = ports.worktreeActions.createRun(target);
      const preparation = yield* Effect.forkChild(setup(actionRun));
      preparing.add(preparation);
      const prepared = yield* Effect.result(Fiber.join(preparation)).pipe(
        Effect.onInterrupt(() => Fiber.interrupt(preparation)),
        Effect.ensuring(Effect.sync(() => preparing.delete(preparation))),
      );
      return { prepared, actionResults: actionRun.results };
    });
  return {
    resolveTaskWorktree: ({ workspaceId, taskId }) =>
      locations
        .taskWorktree(workspaceId, taskId)
        .pipe(Effect.map(({ worktreePath }) => worktreePath)),
    resolveTaskTarget: (input) => resolveTaskSessionTarget({ locations, git, filesystem }, input),
    inspectTask: ({ repoPath, references, fetchRemote, ...target }) =>
      Effect.gen(function* () {
        const { worktreePath } = yield* locations.taskWorktree(target.workspaceId, target.taskId);
        const canonicalRepoPath = yield* git.canonicalizePath(repoPath);
        if (!(yield* git.isGitRepository(canonicalRepoPath)))
          return { canonicalRepoPath, isGitRepository: false, worktree: null };
        yield* requireTaskWorktreeTarget({ git, filesystem }, target, worktreePath);
        const worktree = yield* Effect.result(
          Effect.gen(function* () {
            if (yield* filesystem.exists(worktreePath)) {
              const checkout = yield* Effect.result(
                validateExistingGitTaskWorktree(
                  { gitPort: git },
                  canonicalRepoPath,
                  worktreePath,
                  target.taskId,
                ),
              );
              return { exists: true as const, checkout };
            }
            const fetched = yield* Effect.result(
              Effect.gen(function* () {
                const fetchTarget = yield* resolveTaskFetchTarget(
                  git,
                  canonicalRepoPath,
                  fetchRemote?.trim() || null,
                  references,
                );
                if (!fetchTarget) {
                  return null;
                }
                return yield* remoteFetch.fetchTargetRef({
                  repoPath: canonicalRepoPath,
                  remote: fetchTarget.remote,
                  sourceRef: fetchTarget.sourceRef,
                  trackingRef: fetchTarget.trackingRef,
                });
              }),
            );
            if (Result.isFailure(fetched)) {
              return {
                exists: false as const,
                fetch: Result.fail(fetched.failure),
                references: [],
                branchRefs: Result.succeed({ refs: [], remotes: [] }),
              };
            }
            if (fetched.success?.outcome === "missing") {
              return {
                exists: false as const,
                fetch: Result.succeed(undefined),
                references: references.map((reference) => ({
                  reference,
                  exists: Result.succeed(false),
                })),
                branchRefs: Result.succeed({ refs: [], remotes: [] }),
              };
            }
            const [referenceReads, branchRefs] = yield* Effect.all(
              [
                readReferences(git, canonicalRepoPath, references),
                Effect.result(readBranchRefNames(git, canonicalRepoPath)),
              ],
              { concurrency: "unbounded" },
            );
            return {
              exists: false as const,
              fetch: Result.succeed(undefined),
              references: referenceReads,
              branchRefs,
            };
          }),
        );
        return { canonicalRepoPath, isGitRepository: true, worktree };
      }),
    inspectPlacement: (input) =>
      taskPreparations.run(
        placementKey(input),
        Effect.gen(function* () {
          const { checkout, worktreePath } = yield* locations.taskWorktree(
            input.workspaceId,
            input.taskId,
          );
          if (!checkout) return yield* missingCheckout(input.workspaceId);
          if (!(yield* filesystem.exists(worktreePath))) return { state: "absent" as const };
          yield* validateExistingGitTaskWorktree(
            { gitPort: git },
            checkout.repoPath,
            worktreePath,
            input.taskId,
          );
          return { state: "prepared" as const };
        }),
      ),
    prepareTask: (input) =>
      taskPreparations.run(
        placementKey(input),
        locations.taskWorktree(input.workspaceId, input.taskId).pipe(
          Effect.matchEffect({
            onFailure: unlocatedPreparation<TaskWorktreeSetup>,
            onSuccess: ({ worktreeBase, worktreePath }) =>
              prepare({ ...input, worktreePath }, (actionRun) =>
                prepareTaskWorktree(ports, { ...input, worktreeBase, worktreePath }, actionRun),
              ),
          }),
        ),
      ),
    rollbackTask: (input) =>
      locations.taskWorktree(input.workspaceId, input.taskId).pipe(
        Effect.flatMap(({ worktreeBase, worktreePath }) =>
          rollbackTaskWorktree(ports, { ...input, worktreeBase, worktreePath }).pipe(
            // The runner link keeps a host error.
            Effect.mapError((failure) =>
              toHostOperationError(failure, "worktreeStart.rollbackTask"),
            ),
          ),
        ),
      ),
    inspectWorkspaceRepository: ({ workspaceId, repoPath, newWorktree }) =>
      Effect.gen(function* () {
        const canonicalRepoPath = yield* git.canonicalizePath(repoPath);
        const isGitRepository = yield* git.isGitRepository(canonicalRepoPath);
        const inspection = {
          repoPath: canonicalRepoPath,
          isGitRepository,
          startPointExists: null,
          fetchFailure: null,
          worktree: null,
        };
        if (!isGitRepository || newWorktree === null) return inspection;
        const { startPoint, sessionId } = newWorktree;
        const remote = newWorktree.fetchRemote?.trim() || null;
        if (remote) {
          const fetched = yield* Effect.result(
            Effect.gen(function* () {
              if (startPoint === null) {
                return yield* new HostOperationError({
                  operation: "worktreeStart.fetchTarget",
                  message: `No start point reference was supplied for remote ${remote}.`,
                  details: { repoPath: canonicalRepoPath, remote },
                });
              }
              const branch = yield* verifyRemoteFetchCoverage(
                canonicalRepoPath,
                remote,
                startPoint,
              );
              return yield* remoteFetch.fetchTargetRef({
                repoPath: canonicalRepoPath,
                remote,
                sourceRef: `refs/heads/${branch}`,
                trackingRef: startPoint,
              });
            }),
          );
          if (Result.isFailure(fetched)) {
            return { ...inspection, fetchFailure: fetched.failure };
          }
          if (fetched.success.outcome === "missing") {
            return { ...inspection, startPointExists: false };
          }
        }
        const startPointExists =
          startPoint === null ? null : yield* git.referenceExists(canonicalRepoPath, startPoint);
        if (startPointExists === false) return { ...inspection, startPointExists };
        const namespace = yield* locations.workspaceSessionFolder(workspaceId);
        const dirName =
          newWorktree.dirName ??
          (yield* resolveUniqueManagedWorktreeName(filesystem, namespace, sessionId));
        const workingDirectory = filesystem.join(namespace, dirName);
        const gatePath = yield* worktreeFiles.resolveWorktreeRemovalPath(workingDirectory);
        return {
          ...inspection,
          startPointExists,
          worktree: { dirName, workingDirectory, gatePath },
        };
      }),
    inspectWorkspaceWorktree: ({ repoPath, workingDirectory, plannedBranch, readBranchRefs }) =>
      Effect.gen(function* () {
        if (yield* filesystem.exists(workingDirectory)) return { exists: true, branchRefs: null };
        if (plannedBranch !== null)
          yield* validateWorktreeBranch(
            git,
            repoPath,
            plannedBranch.branch,
            plannedBranch.createBranch,
          );
        const branchRefs = readBranchRefs
          ? yield* Effect.result(readBranchRefNames(git, repoPath))
          : null;
        return { exists: false, branchRefs };
      }),
    prepareWorkspace: (input) =>
      locations.workspaceSessionFolder(input.workspaceId).pipe(
        Effect.matchEffect({
          onFailure: unlocatedPreparation<WorkspaceWorktreeSetup>,
          onSuccess: (namespace) =>
            prepare({ ...input, worktreePath: input.workingDirectory }, (actionRun) =>
              prepareWorkspaceWorktree(ports, { ...input, namespace }, actionRun),
            ),
        }),
      ),
    rollbackWorkspace: (input) =>
      locations
        .workspaceSessionFolder(input.workspaceId)
        .pipe(
          Effect.flatMap((namespace) => rollbackWorkspaceWorktree(ports, { ...input, namespace })),
        ),
    restoreWorkspace: (input) =>
      prepare({ ...input, worktreePath: input.workingDirectory }, (actionRun) =>
        restoreWorkspaceWorktree(ports, input, actionRun),
      ),
    rollbackRestoredWorkspace: (input) => rollbackRestoredWorkspaceWorktree(ports, input),
    stopPreparations: () =>
      Effect.forEach([...preparing], (preparation) => Fiber.interrupt(preparation), {
        concurrency: "unbounded",
        discard: true,
      }),
  };
};
