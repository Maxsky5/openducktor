import type { WorkspaceProviderSetupBegin } from "@openducktor/contracts";
import { connectionOf } from "@openducktor/frontend-core/connection/client-connection";
import { isOutcomeUnknown } from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { setupTargetBranchesOptions } from "@openducktor/frontend-core/queries/workspace-provider-setup";
import { checkNewWorkspace } from "@openducktor/frontend-core/workspaces/checkout-setup";
import type { QueryClient } from "@tanstack/react-query";

export type NewWorkspace = {
  source: WorkspaceProviderSetupBegin;
  workspaceId: string;
  workspaceName: string;
  branch: string;
};

/** A user retry inspects the binding and destination before Git can write to the runner. */
export async function createWorkspace(
  client: QueryClient,
  { source, workspaceId, workspaceName, branch }: NewWorkspace,
) {
  const { runnerId } = source;
  const {
    host: { client: host },
    runnerSelection,
    feedback,
  } = connectionOf(client);
  await checkNewWorkspace(client, workspaceId, source);
  const setup = await host.workspaceProviderSetupBegin(source);
  try {
    let defaultTargetBranch = { branch };
    if (!branch) {
      const { repositoryDefault } = await client.fetchQuery(
        setupTargetBranchesOptions(host, setup),
      );
      if (repositoryDefault.kind === "unknown")
        throw new Error(
          `${repositoryDefault.reason} Open the folder on ${setup.repoPath} and enter a target branch.`,
        );
      defaultTargetBranch = repositoryDefault.targetBranch;
    }
    const result = await host.workspaceProviderSetupCommit({
      ...setup,
      workspaceId,
      workspaceName,
      defaultTargetBranch,
      agentDefaults: {},
    });
    if (result.workspace) runnerSelection.select(workspaceId, runnerId);
    if (!result.workspace || result.phase !== "complete" || result.error)
      throw new Error(
        result.error ?? "Setup is incomplete. Check the workspace list before trying again.",
      );
    return result.workspace;
  } finally {
    await client.invalidateQueries({ queryKey: workspaceQueryKeys.all });
    await host
      .workspaceProviderSetupDiscard({ setupId: setup.setupId })
      .catch((cause) =>
        feedback.show(
          "error",
          isOutcomeUnknown(cause) ? "Setup cleanup unconfirmed" : "Could not close workspace setup",
          { description: errorMessage(cause) },
        ),
      );
  }
}
