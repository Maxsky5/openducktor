import type {
  GitProviderConfig,
  WorkspaceProviderSetupBegin,
  WorkspaceProviderSetupSession,
} from "@openducktor/contracts";
import { repositoryCloneUrls } from "@openducktor/core";
import { connectionOf } from "@openducktor/frontend-core/connection/client-connection";
import { isOutcomeUnknown } from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { gitProviderLabel } from "@openducktor/frontend-core/git/git-provider-label";
import { singleGitlabAccountId } from "@openducktor/frontend-core/queries/gitlab";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import {
  setupDetectionOptions,
  setupStatusOptions,
  setupTargetBranchesOptions,
} from "@openducktor/frontend-core/queries/workspace-provider-setup";
import { checkNewWorkspace } from "@openducktor/frontend-core/workspaces/checkout-setup";
import type { QueryClient } from "@tanstack/react-query";
import type { Confirm } from "@/ui/confirm-dialog";

export type NewWorkspace = {
  source: WorkspaceProviderSetupBegin;
  workspaceId: string;
  workspaceName: string;
  branch: string;
};

type Prompts = {
  confirm: Confirm;
  /** The clone is on disk, so a retry must open this folder and not clone again. */
  onCloned: (repoPath: string) => void;
};

async function withGitlabAccount(client: QueryClient, config: GitProviderConfig) {
  const { repository } = config;
  if (!repository || !("projectPath" in repository)) return config;
  const accountId = await singleGitlabAccountId(client, repository.instanceUrl);
  return accountId ? { ...config, settings: { ...config.settings, accountId } } : config;
}

/**
 * Uses the provider of the repository that the user chose to clone. For an existing folder, it asks
 * first. A closed question never continues.
 */
async function selectProvider(
  client: QueryClient,
  setup: WorkspaceProviderSetupSession,
  source: WorkspaceProviderSetupBegin,
  confirm: Confirm,
): Promise<WorkspaceProviderSetupSession> {
  const host = connectionOf(client).host.client;
  let current = setup;
  let problem: string;
  try {
    const { outcome, candidates } = await client.fetchQuery(setupDetectionOptions(host, setup));
    const config = outcome === "detected" ? candidates[0]?.config : undefined;
    if (config) {
      const label = gitProviderLabel(config.id);
      // Detection reads the remote of the new clone, so only its provider can differ from the choice.
      const selected =
        (source.kind === "clone" && source.repository.provider === config.id) ||
        (await confirm({
          title: `Use ${label} with this workspace?`,
          message: `${label} supplies issues and pull requests for ${repositoryCloneUrls({ provider: config })?.https ?? setup.repoPath}.`,
          confirmLabel: `Use ${label}`,
          cancelLabel: "Do not use",
          icon: "folder-git",
        }));
      // Closing the question also answers false, so a second question asks to continue without it.
      if (selected) {
        current = await host.workspaceProviderSetupSet({
          setupId: setup.setupId,
          revision: setup.revision,
          selection: { kind: "configured", config: await withGitlabAccount(client, config) },
        });
        const { health } = await client.fetchQuery(setupStatusOptions(host, current));
        if (health?.available && health.authenticated && health.repositoryMappingValid)
          return current;
        problem = health?.reason ?? `Check the ${label} connection and repository.`;
      } else problem = `${label} is not selected.`;
    } else if (outcome === "none" && source.kind === "folder") {
      return setup;
    } else {
      problem =
        outcome === "ambiguous"
          ? "The Git remotes name more than one provider repository."
          : "The Git remotes do not name a known provider repository.";
    }
  } catch (cause) {
    problem = errorMessage(cause);
  }
  const skip = await confirm({
    title: "Continue without a Git provider?",
    message: `${problem} You can set up the provider later in desktop or web settings.`,
    confirmLabel: "Continue without",
    cancelLabel: "Stop setup",
    icon: "folder-git",
  });
  if (!skip) throw new Error(`${problem} No workspace was created.`);
  if (current === setup) return setup;
  return host.workspaceProviderSetupSet({
    setupId: current.setupId,
    revision: current.revision,
    selection: { kind: "none" },
  });
}

/** A user retry inspects the binding and destination before Git can write to the runner. */
export async function createWorkspace(
  client: QueryClient,
  { source, workspaceId, workspaceName, branch }: NewWorkspace,
  { confirm, onCloned }: Prompts,
) {
  const { runnerId } = source;
  const {
    host: { client: host },
    runnerSelection,
    feedback,
  } = connectionOf(client);
  await checkNewWorkspace(client, workspaceId, source);
  const begun = await host.workspaceProviderSetupBegin(source);
  if (source.kind === "clone") onCloned(begun.repoPath);
  try {
    const setup = await selectProvider(client, begun, source, confirm);
    let defaultTargetBranch = { branch };
    if (!branch) {
      const { repositoryDefault } = await client.fetchQuery(
        setupTargetBranchesOptions(host, setup),
      );
      if (repositoryDefault.kind === "unknown")
        throw new Error(
          `${repositoryDefault.reason} Enter a target branch under Advanced for ${setup.repoPath}.`,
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
      .workspaceProviderSetupDiscard({ setupId: begun.setupId })
      .catch((cause) =>
        feedback.show(
          "error",
          isOutcomeUnknown(cause) ? "Setup cleanup unconfirmed" : "Could not close workspace setup",
          { description: errorMessage(cause) },
        ),
      );
  }
}
