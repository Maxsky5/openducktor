import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";

export const createCheckoutPathResolver =
  (settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">) => (workspaceId: string) =>
    settings.getLocalRepoConfig(workspaceId).pipe(
      Effect.flatMap(requireCheckout),
      Effect.map(({ repoPath }) => repoPath),
    );
