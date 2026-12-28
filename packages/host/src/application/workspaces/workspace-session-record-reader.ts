import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { GitPort } from "../../ports/git-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

export type WorkspaceSessionRecordReaderDependencies = {
  settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  git: Pick<GitPort, "canonicalizePath">;
  store: Pick<WorkspaceSessionStorePort, "get">;
};

/**
 * Reads the saved Workspace Sessions of a workspace. A scope carries the canonical checkout folder
 * of the workspace for the disk work of the caller; the store reads only `workspaceId`.
 */
export const createWorkspaceSessionRecordReader = ({
  settings,
  git,
  store,
}: WorkspaceSessionRecordReaderDependencies) => {
  const scopeFor = (workspaceId: string) =>
    Effect.gen(function* () {
      const config = yield* settings.getLocalRepoConfig(workspaceId);
      const checkout = yield* requireCheckout(config);
      const repoPath = yield* git.canonicalizePath(checkout.repoPath);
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

/** The saved session of a reserved ID, or null while only a draft has the ID. */
export const findSavedWorkspaceSession = (
  store: Pick<WorkspaceSessionStorePort, "get">,
  { workspaceId, sessionId }: WorkspaceSessionRefInput,
) =>
  store
    .get({ workspaceId, sessionId })
    .pipe(Effect.catchTag("HostResourceError", () => Effect.succeed(null)));
