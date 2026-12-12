import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskSessionTarget, WorktreeStartPort } from "../../../ports/worktree-start-port";
import type { WorktreeLocations } from "../worktrees/worktree-locations";

type TargetCheckPorts = {
  git: Pick<MachineGitPort, "canonicalizePath">;
  filesystem: Pick<FilesystemPort, "exists">;
};

const samePath = (left: string, right: string) =>
  normalizePathForComparison(left) === normalizePathForComparison(right);

/**
 * Whether the target folder is the task worktree. Another path is the task worktree when both
 * folders exist and Git gives them the same real path. `worktreeExists` is known when the check
 * read it.
 */
const checkTargetFolder = (
  { git, filesystem }: TargetCheckPorts,
  targetWorkingDirectory: string,
  worktreePath: string,
) =>
  Effect.gen(function* () {
    if (samePath(targetWorkingDirectory, worktreePath))
      return { isTaskWorktree: true, worktreeExists: undefined };
    const [targetExists, worktreeExists] = yield* Effect.all([
      filesystem.exists(targetWorkingDirectory),
      filesystem.exists(worktreePath),
    ]);
    if (!targetExists || !worktreeExists) return { isTaskWorktree: false, worktreeExists };
    const [canonicalTargetPath, canonicalWorktreePath] = yield* Effect.all([
      git.canonicalizePath(targetWorkingDirectory),
      git.canonicalizePath(worktreePath),
    ]);
    return { isTaskWorktree: samePath(canonicalTargetPath, canonicalWorktreePath), worktreeExists };
  });

/**
 * Fails unless the target folder of a fresh start is the task worktree. Without a target folder,
 * the start uses the task worktree. Returns whether the worktree exists when the check read it.
 */
export const requireTaskWorktreeTarget = (
  ports: TargetCheckPorts,
  {
    taskId,
    role,
    targetWorkingDirectory,
  }: { taskId: string; role: string; targetWorkingDirectory: string | null },
  worktreePath: string,
) =>
  Effect.gen(function* () {
    if (!targetWorkingDirectory) return undefined;
    const check = yield* checkTargetFolder(ports, targetWorkingDirectory, worktreePath);
    if (!check.isTaskWorktree) {
      return yield* new HostValidationError({
        field: "targetWorkingDirectory",
        message: `Fresh ${role} sessions must use canonical task worktree ${worktreePath}.`,
        details: { taskId, role, expected: worktreePath, actual: targetWorkingDirectory },
      });
    }
    return check.worktreeExists;
  });

/**
 * Resolves the task worktree of a session start on this runner and tells whether it exists. A
 * fresh session works only in the task worktree, so another target folder fails the start.
 */
export const resolveTaskSessionTarget = (
  {
    locations,
    ...ports
  }: TargetCheckPorts & { locations: Pick<WorktreeLocations, "taskWorktree"> },
  input: Parameters<WorktreeStartPort["resolveTaskTarget"]>[0],
) =>
  Effect.gen(function* () {
    const { worktreePath } = yield* locations.taskWorktree(input.workspaceId, input.taskId);
    const knownExists = yield* requireTaskWorktreeTarget(ports, input, worktreePath);
    const target: TaskSessionTarget = {
      worktreePath,
      worktreeExists: knownExists ?? (yield* ports.filesystem.exists(worktreePath)),
    };
    return target;
  });
