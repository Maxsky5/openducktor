import { isNoProjectWorkspace } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

/**
 * The saved repository path of a workspace on a runner. It is null only for No project, which reads
 * no settings. Work that needs a repository uses `requireCheckout`.
 */
export const readWorkspaceRepoPath = (
  settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">,
  workspaceId: string,
  runnerId?: string,
) =>
  Effect.gen(function* () {
    if (isNoProjectWorkspace(workspaceId)) return null;
    const config = yield* settings.getLocalRepoConfig(workspaceId);
    return (yield* requireCheckout(config, runnerId)).repoPath;
  });
