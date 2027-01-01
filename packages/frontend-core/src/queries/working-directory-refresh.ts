import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { refreshExternalFilePreviews, refreshWorkspaceFileQueries } from "./filesystem";
import { refreshGitWorkingDirectory } from "./git";

/**
 * Reads the Git data, the files, and the previews of a directory again after work that the user did
 * not start here. Each view shows its own failed read.
 */
export const refreshWorkingDirectoryViews = (
  queryClient: QueryClient,
  { runnerId, workspaceId }: RunnerWorkspaceRef,
  workingDirectory: string,
): void => {
  void refreshGitWorkingDirectory(queryClient, { runnerId, workspaceId }, workingDirectory).catch(
    () => {},
  );
  void refreshWorkspaceFileQueries(queryClient, runnerId, workingDirectory).catch(() => {});
  void refreshExternalFilePreviews(queryClient, runnerId, workingDirectory);
};
