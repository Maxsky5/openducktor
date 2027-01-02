import { NO_PROJECT_WORKSPACE_ID, type GlobalConfig } from "@openducktor/contracts";
import type { ModelSettingsService } from "../../../application/models/model-settings-service";
import { createWorkspaceCheckoutService } from "../../../application/workspaces/workspace-checkout-service";
import { linkedGitlabAccountId, repositoryCloneUrl } from "@openducktor/core";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import {
  createWorkspaceSettingsService,
  type WorkspaceSettingsService,
} from "../../../application/workspaces/workspace-settings-service";
import { createWorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { createCloneRepositoryList } from "../../../adapters/git-providers/clone-repository-list";
import { createCloneRepositoryCommandHandlers } from "../../../interface/commands/clone-repository-command-handlers";
import { createWorkspaceProviderSetupCommandHandlers } from "../../../interface/commands/workspace-provider-setup-command-handlers";
import {
  detectWorkspaceProviders,
  validCloneRepository,
} from "../../../adapters/git-providers/workspace-provider-detection";
import { GithubProviderAdapter } from "../../../adapters/git-providers/github/provider-adapter";
import { createGithubCli } from "../../../adapters/git-providers/github/cli";
import { AzureDevOpsProviderAdapter } from "../../../adapters/git-providers/azure-devops/provider-adapter";
import { createWorkspaceProviderSetupCredentials } from "../../../adapters/git-providers/azure-devops/setup-credentials";
import { createAzureDevOpsProtectedStorage } from "../../../adapters/git-providers/azure-devops/protected-storage";
import { createAzureDevOpsCredentialIndex } from "../../../adapters/git-providers/azure-devops/credential-index";
import { resolveAzureDevOpsEntraClientId } from "../../../config/azure-devops";
import { createAzureOrganizationConnectionService } from "../../../application/workspaces/azure-organization-connection-service";
import { createWorkspaceProviderSetupService } from "../../../application/workspaces/workspace-provider-setup-service";
import type { NodeServerPorts } from "./node-server-ports";
import type { NodeServerCoreInput } from "./node-server-core-types";
import type { NodeGitProviderComposition } from "./git-provider-composition";
import { readOnlineFolders } from "../../../application/workspaces/runner-settings-reads";
import {
  movedWorkspaces,
  type UnusedConnectionRemoval,
} from "../../../application/workspaces/unused-folder-connections";
import type { ReadWorkflowSettingsSource } from "../../../application/workspaces/task-workflow-settings";

export const createNodeWorkspaceProviderSetup = (
  ports: Pick<
    NodeServerPorts,
    | "settingsConfig"
    | "peers"
    | "secrets"
    | "runners"
    | "configDir"
    | "startupEnv"
    | "systemCommands"
    | "toolDiscovery"
    | "runner"
  >,
  input: Pick<NodeServerCoreInput, "eventBus" | "gitProviderFetch"> &
    Pick<NodeGitProviderComposition, "gitlab"> & {
      removeUnusedConnections: UnusedConnectionRemoval;
      modelSettings: ModelSettingsService;
      logFailure: (message: string) => Effect.Effect<void>;
    },
  onWorkspaceAdded: (workspaceId: string) => void,
  readWorkflowSettings: ReadWorkflowSettingsSource,
) => {
  const { runner } = ports;
  const savedSettings = createWorkspaceSettingsService(
    ports.settingsConfig,
    {
      checkouts: runner.checkouts,
      runnerSettings: runner.runnerSettings,
      filesystem: runner.filesystem,
    },
    readWorkflowSettings,
    runner.repositoryFiles,
    runner.runtimeProfiles,
    input.modelSettings,
    runner.usage.resolveSources,
    Effect.suspend(() => {
      onWorkspaceAdded(NO_PROJECT_WORKSPACE_ID);
      return ports.peers
        .notify({ type: "workspace_added", workspaceId: NO_PROJECT_WORKSPACE_ID })
        .pipe(
          Effect.andThen(ports.runners.publishBindings()),
          Effect.asVoid,
          Effect.catch((cause) => input.logFailure(`No project notice: ${cause.message}`)),
        );
    }),
  );
  const { gitlab, removeUnusedConnections } = input;
  const settings: WorkspaceSettingsService = {
    ...savedSettings,
    // A save can unlink a GitLab account: Disconnect, a provider change, or an instance change.
    // The release runs after the commit, so it deletes only accounts that no workspace links now.
    saveSettingsSnapshotWith: (prepared, commit) =>
      savedSettings.saveSettingsSnapshotWith(prepared, commit).pipe(
        Effect.tap(() => gitlab.connection.release(gitlabAccountIds(prepared.current))),
        Effect.tap(() => removeUnusedConnections(movedWorkspaces(prepared))),
      ),
    addWorkspace: (input) =>
      savedSettings.addWorkspace({
        ...input,
        onRegistered: (workspace) => {
          input.onRegistered?.(workspace);
          onWorkspaceAdded(workspace.workspaceId);
        },
      }),
  };
  const { eventBus } = input;
  const fetchImplementation = input.gitProviderFetch ?? fetch;
  const { configDir, startupEnv, systemCommands, toolDiscovery } = ports;
  const { git } = runner;
  const credentials = createWorkspaceProviderSetupCredentials({
    clientId: resolveAzureDevOpsEntraClientId(startupEnv),
    protectedStorage: createAzureDevOpsProtectedStorage({
      configDir: configDir.root,
      headless: ports.secrets,
    }),
    credentialIndex: createAzureDevOpsCredentialIndex({ configDir: configDir.root }),
    readOnlineFolders: readOnlineFolders(runner.runnerSettings),
    fetchImplementation,
    publishConnectionState: (event) => service.connectionUpdated(event),
    publishOrganizationConnectionState: (payload) =>
      eventBus.publish({ channel: "openducktor://azure-devops-connection-updated", payload }),
  });
  const azure = new AzureDevOpsProviderAdapter({
    gitPort: git,
    connectionPort: credentials.connection,
    fetchImplementation,
  });
  const githubCli = createGithubCli({ systemCommands, toolDiscovery });
  const checkout = createWorkspaceCheckoutService({
    settings,
    config: ports.settingsConfig,
    git,
    sessionFolders: runner.sessionFolders,
    checkouts: runner.checkouts,
    runnerSettings: runner.runnerSettings,
    configuredRepository: repositoryCloneUrl,
    validRepository: validCloneRepository,
    clone: runner.cloneCheckout,
    isBound: (ref) =>
      ports.runners.registry.listBindings(ref).pipe(Effect.map((rows) => rows.length > 0)),
    changed: (workspaceId) => Effect.sync(() => onWorkspaceAdded(workspaceId)),
  });
  const service = createWorkspaceProviderSetupService({
    checkout,
    git,
    sessionFolders: runner.sessionFolders,
    newSetupId: randomUUID,
    detectRepositories: (repoPath) =>
      Effect.all([git.listRemoteEndpoints(repoPath), gitlab.connection.knownInstances()], {
        concurrency: 2,
      }).pipe(
        Effect.map(([endpoints, knownInstances]) =>
          detectWorkspaceProviders(endpoints, knownInstances),
        ),
      ),
    settings,
    credentials,
    azure,
    areas: azure.areaPaths(),
    github: new GithubProviderAdapter({ gitPort: git, systemCommands, toolDiscovery }),
    gitlab: gitlab.adapter,
    publish: (payload) =>
      eventBus.publish({ channel: "openducktor://workspace-provider-setup-updated", payload }),
    inspectGithub: (host) =>
      Effect.gen(function* () {
        const commandResult = yield* Effect.result(githubCli.resolve());
        if (commandResult._tag === "Failure")
          return {
            executablePath: null,
            version: null,
            authenticated: false,
            account: null,
            reason: commandResult.failure.message,
          };
        const command = commandResult.success;
        const version = yield* command.readVersion();
        const auth = yield* command.getAuth(host);
        return { executablePath: command.executablePath, version, ...auth };
      }),
  });
  return {
    workspaceSettingsService: settings,
    workspaceAdmissionService: createWorkspaceAdmissionService({
      settingsConfig: ports.settingsConfig,
      workspaceSettingsService: settings,
    }),
    workspaceProviderSetup: service,
    handlers: {
      ...createWorkspaceProviderSetupCommandHandlers(service),
      ...createCloneRepositoryCommandHandlers(
        createCloneRepositoryList({
          systemCommands,
          toolDiscovery,
          gitlabProjects: gitlab.adapter.memberProjects,
          azureRepositories: credentials.organizationConnections.repositories,
        }),
        createAzureOrganizationConnectionService({
          connections: credentials.organizationConnections,
          settings,
        }),
      ),
    },
  };
};

const gitlabAccountIds = (config: GlobalConfig): string[] =>
  Object.values(config.workspaces).flatMap((workspace) => {
    const accountId = linkedGitlabAccountId(workspace.git.provider);
    return accountId ? [accountId] : [];
  });
