import type { SessionWorktreeRemoval } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { SessionWorktreeRemovalPort } from "../../../ports/session-worktree-removal-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { readWorktreeLeftover, removeWorktreeAndFilesystemPath } from "../../git/worktree-removal";
import { validateRemovableBranch } from "../../workspaces/workspace-session-branch-protection";
import { worktreeChanged } from "../../workspaces/workspace-session-worktree-changed";
import {
  backgroundStep,
  updateBackgroundOperation,
} from "../../operation-progress/background-operation-progress";
import type { WorktreeLocations } from "../worktrees/worktree-locations";

/** The machine ports of a Workspace Session worktree removal. */
export type SessionWorktreeRemovalMachinePorts = {
  git: Pick<
    MachineGitPort,
    | "canonicalizePath"
    | "deleteLocalBranch"
    | "getCurrentBranch"
    | "getStatus"
    | "isRegisteredWorktree"
    | "listRefTips"
    | "referenceExists"
    | "removeWorktree"
  >;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<
    MachineWorktreeFilePort,
    | "countLeftoverFiles"
    | "pathIsWithinRoot"
    | "prepareWorktreeAliasRemoval"
    | "removePathIfPresent"
    | "resolvePathWithinRoot"
    | "resolveWorktreePath"
  >;
};

const readSessionLeftover = (
  { git, filesystem, worktreeFiles }: SessionWorktreeRemovalMachinePorts,
  repoPath: string,
  directory: string,
  managedWorktreeBasePath: string,
) =>
  Effect.gen(function* () {
    if (!(yield* filesystem.exists(directory))) return null;
    const leftover = yield* readWorktreeLeftover(
      { gitPort: git, worktreeFiles },
      repoPath,
      directory,
    );
    if (leftover === null) return null;
    const { kind } = yield* worktreeFiles.resolvePathWithinRoot(managedWorktreeBasePath, directory);
    return { ...leftover, isManaged: kind === "descendant" };
  });

/**
 * Removes the worktree of a session, a link to it, and its branch. With the managed worktree base,
 * it also deletes a managed folder that Git dropped in this removal or in an earlier one. With
 * `provedHeadOid`, no user confirmed the removal, so changed files and other commits stop it.
 */
export const removeSessionWorktreeOnMachine = (
  ports: SessionWorktreeRemovalMachinePorts,
  removal: SessionWorktreeRemoval,
  managedWorktreeBasePath: string | null,
) =>
  Effect.gen(function* () {
    const { git, filesystem, worktreeFiles } = ports;
    const { repoPath, workingDirectory, worktreePath, branchName, provedHeadOid } = removal;
    const requireProvedHead = Effect.gen(function* () {
      if (provedHeadOid === undefined) return;
      const [tip] = yield* git.listRefTips(repoPath, [`refs/heads/${branchName}`]);
      if (tip?.oid !== provedHeadOid) return yield* worktreeChanged();
    });
    yield* validateRemovableBranch(git, removal, branchName);
    const aliasRemoval =
      workingDirectory === worktreePath
        ? null
        : yield* worktreeFiles.prepareWorktreeAliasRemoval(workingDirectory, worktreePath);
    // An explicit archive retry can finish a previous partial cleanup.
    const registered = yield* git.isRegisteredWorktree(repoPath, worktreePath);
    const leftover =
      registered || managedWorktreeBasePath === null
        ? null
        : yield* readSessionLeftover(ports, repoPath, worktreePath, managedWorktreeBasePath);
    const removesFolder = registered || leftover !== null;
    if (removesFolder || aliasRemoval) {
      yield* backgroundStep(
        { id: "worktrees", label: "Remove worktree" },
        Effect.gen(function* () {
          if (registered) {
            const current = yield* git.getCurrentBranch(worktreePath);
            if (current.detached || current.name !== branchName)
              return yield* provedHeadOid === undefined
                ? new HostValidationError({
                    field: "branchName",
                    message:
                      "The worktree branch changed. Archive the session again to confirm the new branch.",
                  })
                : worktreeChanged();
          }
          if (provedHeadOid !== undefined) {
            // The removal needs force for a clean worktree with submodules, so Git does not check.
            const hasFiles = registered
              ? (yield* git.getStatus(worktreePath)).length > 0
              : leftover !== null && leftover.fileCount > 0;
            if (hasFiles) return yield* worktreeChanged();
            yield* requireProvedHead;
          }
          if (removesFolder) {
            yield* managedWorktreeBasePath === null
              ? git.removeWorktree(repoPath, worktreePath, true)
              : removeWorktreeAndFilesystemPath(
                  { gitPort: git, filesystem, worktreeFiles },
                  {
                    repoPath,
                    worktreePath,
                    force: true,
                    managedWorktreeBasePath,
                    missingOutsideManagedRootPathPolicy: "fail",
                  },
                );
            yield* updateBackgroundOperation((progress) =>
              progress.addResource("worktrees", {
                kind: "worktree",
                value: worktreePath,
                state: "removed",
              }),
            );
          }
          if (aliasRemoval) yield* aliasRemoval.remove;
        }),
      );
    }
    if (yield* git.referenceExists(repoPath, `refs/heads/${branchName}`)) {
      yield* backgroundStep(
        { id: "branches", label: "Delete local branch" },
        requireProvedHead.pipe(Effect.andThen(git.deleteLocalBranch(repoPath, branchName, true))),
      );
    }
  });

/**
 * The removal of a Workspace Session worktree over the machine ports of the checkout. The runner
 * answers the `sessionWorktree.*` operations with it.
 */
export const createLocalSessionWorktreeRemoval = (
  ports: SessionWorktreeRemovalMachinePorts & {
    locations: Pick<WorktreeLocations, "managedBase">;
  },
): SessionWorktreeRemovalPort => ({
  checksProvedHead: () => Effect.succeed(true),
  readLeftover: ({ workspaceId, repoPath, workingDirectory }) =>
    ports.locations
      .managedBase(workspaceId)
      .pipe(Effect.flatMap((base) => readSessionLeftover(ports, repoPath, workingDirectory, base))),
  removeSessionWorktree: (removal) =>
    Effect.gen(function* () {
      const { workspaceId } = removal;
      const base =
        workspaceId === undefined ? null : yield* ports.locations.managedBase(workspaceId);
      yield* removeSessionWorktreeOnMachine(ports, removal, base);
    }),
});
