import type { RepoConfig } from "@openducktor/contracts";

/**
 * The workspace fields that a Git provider reads, with the folder of its checkout. A provider never
 * reads other settings.
 */
export type GitProviderWorkspace = Pick<RepoConfig, "workspaceId" | "git"> & {
  readonly repoPath: string;
};
