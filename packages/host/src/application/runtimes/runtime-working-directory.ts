import { pathStartsWith } from "@openducktor/path-support";
import {
  isNoProjectWorkspace,
  type AgentSessionScope,
  type RepoConfig,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  hasNestedNodeErrorCode,
  type HostOperationErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineSessionFoldersPort } from "../../ports/session-folders-port";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import {
  classifyWorkspaceCheckout,
  type WorkspaceCheckoutGitPort,
} from "../git/workspace-checkout";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

export type RuntimeWorkingDirectoryDependencies = {
  gitPort: WorkspaceCheckoutGitPort;
  filesystem: Pick<FilesystemPort, "canonicalize">;
  /** The worktree folders of the runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedRoots">;
  sessionFolders: Pick<MachineSessionFoldersPort, "requireFolder">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
};
export type RuntimeWorkingDirectoryInput = {
  runnerId: string;
  workspaceId: string;
  workingDirectory: string;
  sessionScope?: AgentSessionScope | undefined;
};

export const requireRuntimeWorkingDirectory = (
  dependencies: RuntimeWorkingDirectoryDependencies,
  input: RuntimeWorkingDirectoryInput,
) =>
  Effect.gen(function* () {
    if (isNoProjectWorkspace(input.workspaceId)) {
      yield* dependencies.sessionFolders.requireFolder(input.workingDirectory);
      return;
    }
    const repoConfig = yield* dependencies.workspaceSettingsService.getLocalRepoConfig(
      input.workspaceId,
    );
    yield* requireRuntimeWorkingDirectoryOf(dependencies, repoConfig, input);
  });

/** Checks a runtime working directory against the checkout of `repoConfig`. */
export const requireRuntimeWorkingDirectoryOf = (
  dependencies: Pick<
    RuntimeWorkingDirectoryDependencies,
    "filesystem" | "gitPort" | "worktreeBases"
  >,
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
  input: Pick<RuntimeWorkingDirectoryInput, "workspaceId" | "workingDirectory">,
) =>
  Effect.gen(function* () {
    const repoCheckout = yield* requireCheckout(repoConfig);
    const { repoPath } = repoCheckout;
    const canonicalRepoPath = yield* dependencies.filesystem.canonicalize(repoPath);
    const canonicalWorkingDirectory = yield* dependencies.filesystem.canonicalize(
      input.workingDirectory,
    );
    if (pathStartsWith(canonicalWorkingDirectory, canonicalRepoPath)) {
      return;
    }

    for (const root of dependencies.worktreeBases.managedRoots(
      { workspaceId: repoConfig.workspaceId, worktreeBasePath: repoCheckout.worktreeBasePath },
      canonicalRepoPath,
    )) {
      const canonicalRoot = yield* canonicalizeWorktreeBasePath(dependencies.filesystem, root);
      if (canonicalRoot !== null && pathStartsWith(canonicalWorkingDirectory, canonicalRoot))
        return;
    }

    // External worktrees match only at their root, the same as session import.
    const checkout = yield* classifyWorkspaceCheckout(dependencies.gitPort, {
      canonicalRepoPath,
      canonicalDirectory: canonicalWorkingDirectory,
    });
    if (checkout === "local_worktree") {
      return;
    }

    return yield* Effect.fail(
      new HostValidationError({
        field: "workingDirectory",
        message: `Working directory '${input.workingDirectory}' is outside the selected workspace.`,
        details: {
          workspaceId: input.workspaceId,
          workingDirectory: input.workingDirectory,
        },
      }),
    );
  });

export function canonicalizeWorktreeBasePath(
  filesystem: RuntimeWorkingDirectoryDependencies["filesystem"],
  worktreeBasePath: string,
): Effect.Effect<string | null, HostOperationErrorAggregate> {
  // A repository can use its legacy root before the current worktree base exists.
  return filesystem
    .canonicalize(worktreeBasePath)
    .pipe(
      Effect.catchTag("HostOperationError", (error) =>
        hasNestedNodeErrorCode(error, "ENOENT") ? Effect.succeed(null) : Effect.fail(error),
      ),
    );
}
