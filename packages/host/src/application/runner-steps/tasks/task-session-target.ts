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
 * folders exist and Git gives them the same real path.
 */
const isTaskWorktree = (
  { git, filesystem }: TargetCheckPorts,
  targetWorkingDirectory: string,
  worktreePath: string,
) =>
  Effect.gen(function* () {
    if (samePath(targetWorkingDirectory, worktreePath)) return true;
    const [targetExists, worktreeExists] = yield* Effect.all([
      filesystem.exists(targetWorkingDirectory),
      filesystem.exists(worktreePath),
    ]);
    if (!targetExists || !worktreeExists) return false;
    const [canonicalTargetPath, canonicalWorktreePath] = yield* Effect.all([
      git.canonicalizePath(targetWorkingDirectory),
      git.canonicalizePath(worktreePath),
    ]);
    return samePath(canonicalTargetPath, canonicalWorktreePath);
  });

/**
 * Fails unless the target folder of a fresh start is the task worktree. Without a target folder,
 * the start uses the task worktree.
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
    if (!targetWorkingDirectory) return;
    if (!(yield* isTaskWorktree(ports, targetWorkingDirectory, worktreePath))) {
      return yield* new HostValidationError({
        field: "targetWorkingDirectory",
        message: `Fresh ${role} sessions must use canonical task worktree ${worktreePath}.`,
        details: { taskId, role, expected: worktreePath, actual: targetWorkingDirectory },
      });
    }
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
    yield* requireTaskWorktreeTarget(ports, input, worktreePath);
    const target: TaskSessionTarget = {
      worktreePath,
      worktreeExists: yield* ports.filesystem.exists(worktreePath),
    };
    return target;
  });
