import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";

/** The folder of the checkout of a workspace on the embedded runner. */
export const createCheckoutPathResolver =
  (settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">) => (workspaceId: string) =>
    settings.getLocalRepoConfig(workspaceId).pipe(
      Effect.flatMap(requireCheckout),
      Effect.map(({ repoPath }) => repoPath),
    );
