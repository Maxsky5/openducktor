import {
  createCheckoutPass,
  openPullRequestProvider,
  type WorkspacePullRequestPass,
} from "../../pull-requests/workspace-pull-request-pass";
import { gitProviderWorkspaceOf } from "../../git/git-provider-workspace";
import type { TaskSyncTargets, RunOnCheckout } from "./task-sync-targets";
import type { HostError } from "../../../effect/host-errors";
import { Effect } from "effect";
import type { GitProviderResolver } from "../../git/git-provider-resolver";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import type { WorkspaceCatalog, WorkspaceRef } from "@openducktor/contracts";
import type { RepoPullRequestSyncResult } from "../task-service";

export const workspaceSyncSkip = (
  catalog: WorkspaceCatalog,
  workspaceId: string,
): Extract<RepoPullRequestSyncResult, { ran: false }> | null => {
  if (catalog.incompleteRemovals.some(({ workspace }) => workspace.workspaceId === workspaceId)) {
    return {
      ran: false,
      changedTaskIds: [],
      reason: "workspace_unavailable",
      message: "Workspace removal is incomplete. Finish removal from the workspace rail.",
    };
  }
  const workspace = [...catalog.openWorkspaces, ...catalog.closedWorkspaces].find(
    (entry) => entry.workspaceId === workspaceId,
  );
  if (!workspace) {
    return {
      ran: false,
      changedTaskIds: [],
      reason: "workspace_unavailable",
      message:
        "The workspace is no longer registered. Open the workspace before syncing pull requests.",
    };
  }
  if (catalog.closedWorkspaces.some((entry) => entry.workspaceId === workspaceId)) {
    return {
      ran: false,
      changedTaskIds: [],
      reason: "workspace_closed",
      message: "The workspace closed before sync started. Reopen it before syncing pull requests.",
    };
  }
  return null;
};

/** The provider selection belongs to the server even when every runner is offline. */
export const openPullRequestSync = (
  input: WorkspaceRef,
  dependencies: {
    syncTargets: TaskSyncTargets;
    gitProviderResolver: GitProviderResolver;
    workspaceSettingsService: WorkspaceSettingsService;
  },
) =>
  Effect.gen(function* () {
    const server = yield* dependencies.workspaceSettingsService.getEffectiveRepoConfig(
      input,
      "server",
    );
    const provider = yield* openPullRequestProvider(dependencies.gitProviderResolver, server);
    if (!provider.ran) return provider;
    const targets = yield* dependencies.syncTargets(input.workspaceId);
    const checkouts = new Map<string, PullRequestCheckout | null>();
    for (const [runnerId, run] of targets) {
      if (!run) {
        checkouts.set(runnerId, null);
        continue;
      }
      const read = yield* Effect.cached(
        Effect.gen(function* () {
          const repoSettings = yield* dependencies.workspaceSettingsService.readRepoSettings(input);
          const repoConfig = yield* gitProviderWorkspaceOf({
            ...server,
            checkouts: repoSettings.local.checkouts,
          });
          return yield* createCheckoutPass({
            workspaceId: input.workspaceId,
            repoSettings,
            repoConfig,
            ...provider,
          });
        }),
      );
      checkouts.set(runnerId, { run, read });
    }
    if (![...targets.values()].some(Boolean))
      return {
        ran: false,
        reason: "workspace_unavailable",
        message: "No checkout is available for pull request sync. Reconnect a runner.",
      } satisfies PullRequestSyncOpening;
    return { ran: true as const, pass: { workspaceId: input.workspaceId, checkouts } };
  });

export type PullRequestCheckout = {
  run: RunOnCheckout;
  read: Effect.Effect<WorkspacePullRequestPass, HostError>;
};

/** Tasks and sessions share provider reads only within the same checkout. */
export type PullRequestSync = {
  workspaceId: string;
  checkouts: ReadonlyMap<string, PullRequestCheckout | null>;
};
export type PullRequestSyncOpening =
  | { ran: true; pass: PullRequestSync }
  | Omit<Extract<RepoPullRequestSyncResult, { ran: false }>, "changedTaskIds">;

/** Opens the pull request pass of a workspace with the services of the server. */
export const createPullRequestPassOpener =
  (dependencies: Parameters<typeof openPullRequestSync>[1]) => (workspaceId: string) =>
    openPullRequestSync({ workspaceId }, dependencies);
