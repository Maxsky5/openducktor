import type { RepoConfig, SharedSettingName, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { workspaceMatchesScope, workspaceScopeMismatch } from "../domain/workspace-scope";
import {
  localRepoSettingsRead,
  type RepoSettingsRead,
  repoSettingsResolution,
} from "../application/workspaces/shared-repo-settings-reads";

type ConfigSource = RepoConfig | ((workspaceId: string) => RepoConfig);

/** The saved config of `workspace`. A scope that no longer matches fails, as in the host. */
const readConfig = (source: ConfigSource, workspace: string | WorkspaceRef) =>
  Effect.suspend(() => {
    const config =
      source instanceof Function
        ? source(workspace instanceof Object ? workspace.workspaceId : workspace)
        : source;
    return workspace instanceof Object && !workspaceMatchesScope(workspace, config)
      ? Effect.fail(workspaceScopeMismatch())
      : Effect.succeed(config);
  });

/**
 * The settings reads of a workspace whose checkout has no trusted shared file. Each read returns
 * the saved values of `source`.
 */
export const savedRepoSettingsReads = (source: ConfigSource) => ({
  getEffectiveRepoConfig: (workspace: string | WorkspaceRef, scope?: "server") =>
    readConfig(source, workspace).pipe(
      Effect.map((saved) => ({
        ...saved,
        checkouts: scope === "server" ? [] : saved.checkouts,
        blockedSharedSettings: null,
      })),
    ),
  readRepoSettings: (workspace: string | WorkspaceRef) =>
    readConfig(source, workspace).pipe(Effect.map(localRepoSettingsRead)),
  getLocalRepoConfig: (workspace: string | WorkspaceRef) => readConfig(source, workspace),
});

/** `read` when a broken trusted settings file blocks `names`. */
export const blockSharedSettings = (
  read: RepoSettingsRead,
  names: readonly SharedSettingName[],
): RepoSettingsRead => ({
  ...read,
  [repoSettingsResolution]: {
    ...read[repoSettingsResolution],
    blocked: {
      names: [...names],
      problem: {
        path: ".openducktor.json",
        message: ".openducktor.json is not valid JSON.",
        nextAction: "Fix the JSON syntax, then save the file.",
      },
    },
  },
});
