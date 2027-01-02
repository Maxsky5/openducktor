import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { noRepository } from "../../domain/workspace-checkout";
import type { GitPort } from "../../ports/git-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { readWorkspaceRepoPath } from "./workspace-repo-path";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

export type WorkspaceSessionRecordReaderDependencies = {
  settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  git: Pick<GitPort, "canonicalizePath">;
  store: Pick<WorkspaceSessionStorePort, "get">;
};

/**
 * Reads the saved Workspace Sessions of a workspace. A scope carries the canonical checkout folder
 * of the workspace for the disk work of the caller; the store reads only `workspaceId`. The folder
 * is null only for No project. Work that runs Git narrows it with `requireRepoPath`.
 */
export const createWorkspaceSessionRecordReader = ({
  settings,
  git,
  store,
}: WorkspaceSessionRecordReaderDependencies) => {
  const scopeFor = (workspaceId: string) =>
    Effect.gen(function* () {
      const saved = yield* readWorkspaceRepoPath(settings, workspaceId);
      const repoPath = saved === null ? null : yield* git.canonicalizePath(saved);
      return { workspaceId, repoPath };
    });
  const recordFor = (input: WorkspaceSessionRefInput) =>
    Effect.gen(function* () {
      const scope = yield* scopeFor(input.workspaceId);
      const ref = { ...scope, sessionId: input.sessionId };
      const session = yield* store.get(ref);
      return { ref, session };
    });

  return { scopeFor, recordFor };
};

/** The scope of a saved session. Only No project has no checkout folder. */
export type WorkspaceSessionScope = { workspaceId: string; repoPath: string | null };

/** The scope of work that runs Git. It fails for No project. */
export const requireRepoPath = <Scope extends WorkspaceSessionScope>(scope: Scope) =>
  scope.repoPath === null
    ? Effect.fail(noRepository())
    : Effect.succeed({ ...scope, repoPath: scope.repoPath });

/** The saved session of a reserved ID, or null while only a draft has the ID. */
export const findSavedWorkspaceSession = (
  store: Pick<WorkspaceSessionStorePort, "get">,
  { workspaceId, sessionId }: WorkspaceSessionRefInput,
) =>
  store
    .get({ workspaceId, sessionId })
    .pipe(Effect.catchTag("HostResourceError", () => Effect.succeed(null)));
