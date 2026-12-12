import type { GitReadContext, WorkspaceSessionExecutionTarget } from "@openducktor/contracts";
import { Effect } from "effect";
import type { MachineGitPort } from "../../ports/git-port";
import { invalidTargetField } from "../workspaces/workspace-session-target-planning";
import { classifyWorkspaceCheckout, type WorkspaceCheckoutGitPort } from "./workspace-checkout";

/** The machine ports of the check of a saved target. */
export type WorkspaceSessionTargetCheckPorts = {
  git: Pick<MachineGitPort, "canonicalizePath"> & WorkspaceCheckoutGitPort;
};

/**
 * Checks that a saved target is still its checkout of the workspace, and returns its real path.
 * It runs on the machine of the checkout. The server calls `CheckoutReadPort.validateSessionTarget`.
 */
export const validateWorkspaceSessionTarget = (
  { git }: WorkspaceSessionTargetCheckPorts,
  repoPath: string,
  target: WorkspaceSessionExecutionTarget,
  readContext?: GitReadContext,
) =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* git.canonicalizePath(repoPath);
    const canonicalPath = yield* git.canonicalizePath(target.workingDirectory);
    const checkout = yield* classifyWorkspaceCheckout(
      git,
      { canonicalRepoPath, canonicalDirectory: canonicalPath },
      readContext,
    );
    if (checkout === "not_git_directory") {
      return yield* invalidTargetField(
        "workingDirectory",
        `The directory of this session is not a Git checkout: ${target.workingDirectory}. Restore the checkout at this path, or archive this session.`,
      );
    }
    if (checkout === target.kind) return canonicalPath;
    if (target.kind === "local_repo_root") {
      return yield* invalidTargetField(
        "workingDirectory",
        `This session works in ${target.workingDirectory}, but the workspace repository is now ${repoPath}. Archive this session and start a new one.`,
      );
    }
    if (checkout === "local_repo_root") {
      return yield* invalidTargetField(
        "workingDirectory",
        `The worktree of this session is now the repository checkout: ${canonicalPath}. Archive this session, or start a Current checkout session.`,
      );
    }
    return yield* invalidTargetField(
      "workingDirectory",
      `The directory of this session is not a registered worktree of ${repoPath}: ${canonicalPath}. If you moved this worktree, run git worktree repair in it. Otherwise archive this session.`,
    );
  });
