import { createNodeHtmlPreviewFilePort } from "../../../adapters/node/filesystem-html-preview-file-port";
import { createNodeSessionHtmlPreviewStore } from "../../../adapters/node/filesystem-session-html-preview-store";
import {
  createSessionHtmlPreviewService,
  type CreateSessionHtmlPreviewServiceInput,
} from "../../../application/html-previews/session-html-preview-service";
import { createSessionHtmlPreviewCommandHandlers } from "../../../interface/commands/session-html-preview-command-handlers";

/**
 * Composes the workspace-folder HTML preview store, service, and host command handlers of a
 * runner. The previews live under the config root of the runner.
 */
export const createNodeHtmlPreviewServices = (
  configRoot: string,
  settings: Pick<
    CreateSessionHtmlPreviewServiceInput,
    "workspaceSettingsService" | "worktreeBases" | "sessionFolders"
  >,
) => {
  const store = createNodeSessionHtmlPreviewStore({ configDir: configRoot });
  const service = createSessionHtmlPreviewService({
    store,
    filePort: createNodeHtmlPreviewFilePort({ blockedRoots: [configRoot] }),
    ...settings,
  });
  return {
    store,
    service,
    handlers: createSessionHtmlPreviewCommandHandlers(service),
  };
};
