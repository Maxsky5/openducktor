import { NO_PROJECT_WORKSPACE_ID, NO_PROJECT_WORKSPACE_NAME } from "@openducktor/contracts";
import type { ServerRepoConfig } from "../ports/settings-config-port";
import { serverRepoConfigSchema } from "./server-settings";

/**
 * The default settings of No project. Each read before the first use gives them, and the first use
 * saves them. The record needs a target branch, but No project has no repository and never reads it.
 */
export const noProjectRepoConfig = (): ServerRepoConfig =>
  serverRepoConfigSchema.parse({
    workspaceId: NO_PROJECT_WORKSPACE_ID,
    workspaceName: NO_PROJECT_WORKSPACE_NAME,
    defaultTargetBranch: { branch: "main" },
  });
