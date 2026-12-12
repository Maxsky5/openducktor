import { workspaceCheckoutMissingMessage } from "@openducktor/frontend-core/workspaces/workspace-runner";

/** The failure of a view that needs the repository folder of a workspace that has none. */
export const workspaceCheckoutMissingFailure = (workspaceName: string) => ({
  title: "Repository Folder Missing",
  message: workspaceCheckoutMissingMessage(workspaceName),
});
