import path from "node:path";
import { Effect } from "effect";
import {
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../../effect/host-errors";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../../ports/agent-session-live-adapter-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";

/**
 * Wraps the runner's worktree-removal machine ports so every registered runtime releases watchers,
 * file-search indexes, or pending unloads on a worktree directory right before Git or filesystem
 * deletion touches it.
 */
export const withWorktreeDirectoryRelease = ({
  git,
  filesystem,
  worktreeFiles,
  adapterRegistry,
}: {
  git: MachineGitPort;
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
  worktreeFiles: MachineWorktreeFilePort;
  adapterRegistry: Pick<AgentSessionLiveAdapterRegistryPort, "list">;
}) => {
  const releasePaths = (
    adapters: ReadonlyArray<AgentSessionLiveAdapterPort>,
    directories: readonly string[],
  ): Effect.Effect<void, HostOperationErrorAggregate> => {
    const unique = [...new Set(directories.filter((directory) => directory.length > 0))];
    if (adapters.length === 0 || unique.length === 0) return Effect.void;
    return Effect.forEach(
      unique,
      (directory) =>
        Effect.forEach(
          adapters,
          (adapter) =>
            adapter.releaseDirectory(directory).pipe(
              Effect.mapError((failure) =>
                toHostOperationError(failure, "runner.releaseWorktreeDirectory", {
                  directory,
                  runtimeId: adapter.binding.runtimeId,
                  runtimeKind: adapter.binding.runtimeKind,
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        ),
      { concurrency: "unbounded", discard: true },
    );
  };

  const releaseTarget = (
    adapters: ReadonlyArray<AgentSessionLiveAdapterPort>,
    targetPath: string,
    repoPath?: string,
  ): Effect.Effect<void, HostOperationErrorAggregate> =>
    Effect.gen(function* () {
      const effective =
        repoPath === undefined || path.isAbsolute(targetPath)
          ? targetPath
          : path.join(repoPath, targetPath);
      const canonical = yield* filesystem
        .canonicalize(effective)
        .pipe(Effect.catch(() => Effect.succeed(effective)));
      yield* releasePaths(adapters, [effective, canonical]);
    });

  const removeWorktree: MachineGitPort["removeWorktree"] = (repoPath, worktreePath, force) =>
    Effect.gen(function* () {
      const adapters = adapterRegistry.list();
      if (adapters.length > 0) {
        yield* releaseTarget(adapters, worktreePath, repoPath);
      }
      return yield* git.removeWorktree(repoPath, worktreePath, force);
    });

  const removePathIfPresent: MachineWorktreeFilePort["removePathIfPresent"] = (inputPath) =>
    Effect.gen(function* () {
      const adapters = adapterRegistry.list();
      if (
        adapters.length > 0 &&
        (yield* filesystem.exists(inputPath).pipe(Effect.catch(() => Effect.succeed(true))))
      ) {
        yield* releaseTarget(adapters, inputPath);
      }
      return yield* worktreeFiles.removePathIfPresent(inputPath);
    });

  const prepareWorktreeAliasRemoval: MachineWorktreeFilePort["prepareWorktreeAliasRemoval"] = (
    workingDirectory,
    worktreePath,
  ) =>
    worktreeFiles
      .prepareWorktreeAliasRemoval(workingDirectory, worktreePath)
      .pipe(Effect.tap(() => releasePaths(adapterRegistry.list(), [workingDirectory])));

  // SAFETY: `Object.create(git)` inherits all properties of `git` by prototype lookup,
  // and `Object.assign` overrides only type-checked methods of the same port.
  const wrappedGit = Object.assign(Object.create(git) as MachineGitPort, { removeWorktree });

  // SAFETY: `Object.create(worktreeFiles)` inherits all properties of `worktreeFiles` by prototype
  // lookup, and `Object.assign` overrides only type-checked methods of the same port.
  const wrappedWorktreeFiles = Object.assign(
    Object.create(worktreeFiles) as MachineWorktreeFilePort,
    {
      removePathIfPresent,
      prepareWorktreeAliasRemoval,
    },
  );

  return {
    git: wrappedGit,
    worktreeFiles: wrappedWorktreeFiles,
    releaseDirectory: (directory: string) => releasePaths(adapterRegistry.list(), [directory]),
  };
};
