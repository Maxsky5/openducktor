import type {
  GitReadContext,
  WorkspaceSessionExecutionTarget,
  WorkspaceSessionFolderTarget,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { MachineGitPort } from "../../ports/git-port";
import {
  type MachineSessionFoldersPort,
  requireOutsideSessionFolders,
} from "../../ports/session-folders-port";
import { invalidTargetField } from "../workspaces/workspace-session-target-planning";
import { classifyWorkspaceCheckout, type WorkspaceCheckoutGitPort } from "./workspace-checkout";

type CheckoutTarget = Exclude<WorkspaceSessionExecutionTarget, WorkspaceSessionFolderTarget>;
type CheckoutTargetGitPort = Pick<MachineGitPort, "canonicalizePath"> & WorkspaceCheckoutGitPort;

/** The machine ports of the check of a saved target. */
export type WorkspaceSessionTargetCheckPorts = {
  git: CheckoutTargetGitPort;
  sessionFolders: Pick<MachineSessionFoldersPort, "requireFolder" | "findInside">;
};

/**
 * Checks that a saved target is still its checkout of the workspace, or an existing session folder,
 * and returns its real path. It refuses a checkout in the session folders. Only a session folder has
 * no `repoPath`, and its check runs no Git. It runs on the machine of the folder. The server calls
 * `CheckoutReadPort.validateSessionTarget`.
 */
export const validateWorkspaceSessionTarget = (
  { git, sessionFolders }: WorkspaceSessionTargetCheckPorts,
  repoPath: string | null,
  target: WorkspaceSessionExecutionTarget,
  readContext?: GitReadContext,
) => {
  if (target.kind === "session_folder" && repoPath === null)
    return sessionFolders.requireFolder(target.workingDirectory);
  if (target.kind === "session_folder" || repoPath === null)
    return invalidTargetField(
      "workingDirectory",
      `The saved folder of this session does not match its workspace: ${target.workingDirectory}. Archive this session and start a new one.`,
    );
  return requireOutsideSessionFolders(sessionFolders, target.workingDirectory).pipe(
    Effect.andThen(validateCheckoutTarget(git, repoPath, target, readContext)),
  );
};

/** Checks that a saved target is still its checkout of the repository, and returns its real path. */
export const validateCheckoutTarget = (
  git: CheckoutTargetGitPort,
  repoPath: string,
  target: CheckoutTarget,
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
