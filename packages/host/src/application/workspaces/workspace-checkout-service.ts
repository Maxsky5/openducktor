import type {
  CloneRepository,
  RepoGitConfig,
  WorkspaceCheckoutAttach,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { GitPort } from "../../ports/git-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import {
  hasNestedNodeErrorCode,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

const invalid = (message: string) => new HostValidationError({ field: "source", message });

type CheckoutGit = Pick<GitPort, "readCheckout" | "canonicalizePath">;

export const requireCheckoutRoot = (git: CheckoutGit, path: string) =>
  Effect.gen(function* () {
    const repoPath = yield* git
      .canonicalizePath(path)
      .pipe(
        Effect.mapError((error) =>
          hasNestedNodeErrorCode(error, "ENOENT")
            ? invalid(`The folder ${path} does not exist on this runner. Check the path.`)
            : error,
        ),
      );
    const checkout = yield* git.readCheckout(repoPath);
    if (!checkout || checkout.root !== repoPath)
      return yield* invalid("Choose the Git repository root on this runner.");
    return repoPath;
  });

export const createWorkspaceCheckoutService = (deps: {
  settings: Pick<WorkspaceSettingsService, "getWorkspaceCatalog" | "resolveWorkspacePath">;
  config: Pick<SettingsConfigPort, "readRepoConfig" | "applyConfigChange">;
  git: CheckoutGit;
  checkouts: Pick<WorkspaceCheckoutsPort, "create">;
  runnerSettings: RunnerSettingsReadPort;
  configuredRepository(git: RepoGitConfig): CloneRepository | null;
  validRepository(repository: CloneRepository): boolean;
  clone(url: string, destination: string): Effect.Effect<{ repoPath: string }, Error>;
  changed(workspaceId: string, runnerId: string): Effect.Effect<void>;
}) => {
  const clone = (repository: CloneRepository, destination: string) =>
    Effect.gen(function* () {
      if (!deps.validRepository(repository))
        return yield* invalid(
          "Choose a valid HTTPS or SSH repository address for this provider. Remove any credentials.",
        );
      const { repoPath } = yield* deps
        .clone(repository.url, destination)
        .pipe(Effect.mapError((error) => toHostOperationError(error, "checkouts.clone")));
      return repoPath;
    });
  const attach = ({ workspaceId, runnerId, source }: WorkspaceCheckoutAttach) =>
    Effect.gen(function* () {
      const repo = yield* deps.config.readRepoConfig(workspaceId);
      if (!repo || repo.removal || repo.closed)
        return yield* invalid("Select an open workspace to attach a checkout.");
      const existing = (yield* deps.runnerSettings.readValues()).checkouts.get(workspaceId);
      let path: string;
      if (source.kind === "clone") {
        if (existing)
          return yield* invalid(
            "This runner already has a checkout. Review its folder in Settings before cloning.",
          );
        const repository = deps.configuredRepository(repo.git);
        if (!repository)
          return yield* invalid(
            "Configure the Git provider and repository for this workspace before cloning.",
          );
        path = yield* clone(repository, source.destination);
      } else path = source.repoPath;
      const repoPath = yield* requireCheckoutRoot(deps.git, path);
      const resolution = yield* deps.settings.resolveWorkspacePath(repoPath);
      if (resolution.kind !== "new" && existing?.repoPath !== repoPath)
        return yield* invalid("This folder belongs to another workspace on this runner.");
      yield* deps.checkouts.create({ workspaceId, repoPath, worktreeBasePath: null });
      const inventory = yield* deps.runnerSettings.readValues();
      if (
        inventory.runnerId !== runnerId ||
        inventory.checkouts.get(workspaceId)?.repoPath !== repoPath
      )
        return yield* invalid(
          "The runner did not confirm the requested checkout. Check its folder before trying again.",
        );
      yield* deps.config.applyConfigChange(
        (current) => {
          const latest = current.workspaces[workspaceId];
          if (
            !latest ||
            latest.closed ||
            latest.removal ||
            (source.kind === "clone" &&
              deps.configuredRepository(latest.git)?.url !==
                deps.configuredRepository(repo.git)?.url)
          )
            throw invalid("The workspace changed. Check the checkout and attach its folder again.");
          return current;
        },
        [workspaceId],
        { workspaceId, runnerId },
      );
      yield* deps.changed(workspaceId, runnerId);
      const record = (yield* deps.settings.getWorkspaceCatalog()).openWorkspaces.find(
        (item) => item.workspaceId === workspaceId,
      );
      if (!record)
        return yield* invalid(
          "The checkout is registered. Reload the workspace to see its current state.",
        );
      return record;
    });
  return { clone, attach };
};
export type WorkspaceCheckoutService = ReturnType<typeof createWorkspaceCheckoutService>;
