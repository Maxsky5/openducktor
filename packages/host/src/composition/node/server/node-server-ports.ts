import { Effect } from "effect";
import { withGlobalConfigCommit } from "../../../adapters/config/config-commit";
import type { GitProviderFetch } from "../../../adapters/git-providers/git-provider-fetch";
import {
  createServerRunnerPorts,
  type ServerRunnerPorts,
} from "../../../adapters/runner-link/server-side/remote-runner-ports";
import { withRepositoryWorkflows } from "../../../application/workflow-library/repository-workflow-catalog";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";
import { createNodeGitProviderComposition } from "./git-provider-composition";
import type { NodeServerStorage } from "./node-shared-storage";

/**
 * The ports of the server: its storage, its settings and workflows, and the remote ports of the
 * embedded runner. Each method of a remote port that reads the disk is one runner operation.
 */
export type NodeServerPorts = Omit<
  NodeServerStorage,
  "workspaceWorkflowStore" | "registerRunner"
> & {
  settingsConfig: SettingsConfigPort;
  workspaceWorkflows: WorkspaceWorkflowPort;
  /** The remote ports of the runner that the server welcomed on the runner link. */
  runner: ServerRunnerPorts;
};

/**
 * Registers the runner of the link, and builds the ports and the Git providers of the server. The
 * server reaches the runner store and the machine only through runner operations.
 */
export const createNodeServerPorts = (
  input: {
    gitProviderFetch?: GitProviderFetch | undefined;
    eventBus?: HostEventBusPort | undefined;
    onBackgroundFailure(failure: HostOperationErrorAggregate): Effect.Effect<void, never>;
  },
  { registerRunner, workspaceWorkflowStore, ...storage }: NodeServerStorage,
  link: RunnerLinkPort,
) =>
  Effect.gen(function* () {
    // The server registers the runner that sent `runner.hello` on the link.
    yield* registerRunner(link.runner.runnerId);
    const runner = createServerRunnerPorts(link);
    // A saved setting is durable before the runner applies it, so a failed push does not fail
    // the save.
    const settingsConfig = withGlobalConfigCommit(storage.settingsConfig, (committed) =>
      runner.runnerSettings
        .applyRunnerSettings(committed)
        .pipe(Effect.catch(input.onBackgroundFailure)),
    );
    const ports: NodeServerPorts = {
      ...storage,
      settingsConfig,
      workspaceWorkflows: withRepositoryWorkflows(workspaceWorkflowStore, {
        settingsConfig,
        runnerId: runner.runnerId,
        checkouts: runner.checkouts,
        repositoryFiles: runner.repositoryFiles,
      }),
      runner,
    };
    const gitProviders = yield* createNodeGitProviderComposition({
      gitProviderFetch: input.gitProviderFetch,
      hostDatabase: storage.taskDatabase,
      configDir: storage.configDir.root,
      gitPort: runner.git,
      processEnv: storage.startupEnv,
      eventBus: input.eventBus,
      systemCommands: storage.systemCommands,
      toolDiscovery: storage.toolDiscovery,
    });
    return { ports, gitProviders };
  });
