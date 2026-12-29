import { Effect } from "effect";
import type { AzureDevOpsConnectionPort } from "../../ports/azure-devops-connection-port";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import type { ServerRunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { PreparedSettingsSnapshot } from "./workspace-settings-model";

type ChangedWorkspace = {
  readonly config: Pick<GitProviderWorkspace, "workspaceId" | "git">;
  /** The folder that a checkout left, when the server knows it. */
  readonly leftFolder?: string;
};

export type UnusedConnectionRemoval = (
  workspaces: readonly ChangedWorkspace[],
) => Effect.Effect<void>;

/** The workspaces with a checkout that a settings save moved to another folder. */
export const movedWorkspaces = ({
  current,
  edits,
}: Pick<PreparedSettingsSnapshot, "current" | "edits">): ChangedWorkspace[] =>
  Object.entries(edits.workspaces ?? {}).flatMap(([workspaceId, { checkout }]) => {
    const config = current.workspaces[workspaceId];
    const leftFolder = checkout?.expectedRepoPath;
    if (!config || !leftFolder || !checkout.repoPath || checkout.repoPath === leftFolder) return [];
    return [{ config, leftFolder }];
  });

/**
 * Removes the saved Azure DevOps connections of folders that no checkout of the workspace uses now.
 * A connection belongs to one folder, so no view can show or disconnect such a connection. The
 * change of the workspace is already saved, so a failure is only logged.
 */
export const createUnusedConnectionRemoval =
  ({
    connection,
    readInventory,
    logFailure,
  }: {
    connection: Pick<AzureDevOpsConnectionPort, "removeUnusedCredentials">;
    readInventory: ServerRunnerSettingsReadPort["readInventory"];
    logFailure(message: string): Effect.Effect<void>;
  }): UnusedConnectionRemoval =>
  (workspaces) =>
    Effect.forEach(
      workspaces,
      ({ config, leftFolder }) => {
        const { workspaceId } = config;
        return Effect.gen(function* () {
          const { bindingsByWorkspace, values } = yield* readInventory(workspaceId);
          const folders = (bindingsByWorkspace.get(workspaceId) ?? []).map(
            ({ runnerId }) => values.get(runnerId)?.checkouts.get(workspaceId)?.repoPath,
          );
          // An offline runner does not report its folder, so each connection can belong to it.
          if (!folders.every((folder) => folder !== undefined)) return;
          yield* connection.removeUnusedCredentials(config, folders, leftFolder);
        }).pipe(
          Effect.catch(({ message }) =>
            logFailure(
              `Could not remove the unused Azure DevOps connections of workspace ${workspaceId}: ${message}`,
            ),
          ),
        );
      },
      { concurrency: "unbounded", discard: true },
    );
