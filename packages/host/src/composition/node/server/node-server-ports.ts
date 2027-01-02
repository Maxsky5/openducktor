import { withRunnerNames } from "../../../application/runners/session-folder-runner-names";
import { observeOnlineRunner } from "../../../application/runners/observe-online-runner";
import type { ServerInstancePort } from "../../../ports/server-instance-port";
import { shareRunnerReads } from "../../../application/runners/share-runner-reads";
import {
  readOnlineFolders,
  readRunnerInventory,
  viewRunnerInventory,
} from "../../../application/workspaces/runner-settings-reads";
import { Effect } from "effect";
import { withGlobalConfigCommit } from "../../../adapters/config/config-commit";
import {
  createServerRunnerPorts,
  type ServerRunnerPorts,
} from "../../../adapters/runner-link/server-side/remote-runner-ports";
import { withRepositoryWorkflows } from "../../../application/workflow-library/repository-workflow-catalog";
import { toHostOperationError, type HostError } from "../../../effect/host-errors";
import { createRoutedRunnerCalls } from "../../../interface/runner-link/server/routed-runner";
import {
  createRunnerRegistry,
  type RunnerRegistry,
} from "../../../application/runners/runner-registry";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";
import { createNodeGitProviderComposition } from "./git-provider-composition";
import type { NodeServerCoreInput } from "./node-server-core-types";
import type { NodeServerStorage } from "./node-shared-storage";

export type NodeServerPorts = Omit<NodeServerStorage, "workspaceWorkflowStore"> & {
  settingsConfig: SettingsConfigPort;
  workspaceWorkflows: WorkspaceWorkflowPort;
  /** Each operation uses the runner link that the server admitted for the request. */
  runner: ServerRunnerPorts;
  runners: RunnerRegistry;
  peers: ServerInstancePort;
};

/**
 * Builds the registry, the ports and the Git providers of the server. The
 * server reaches the runner store and the machine only through runner operations.
 */
export const createNodeServerPorts = (
  input: Pick<NodeServerCoreInput, "gitProviderFetch" | "eventBus" | "onBackgroundFailure">,
  { workspaceWorkflowStore, ...storage }: NodeServerStorage,
  peers: NodeServerPorts["peers"],
) =>
  Effect.gen(function* () {
    const runners = createRunnerRegistry({
      store: storage.registrations,
      serverId: storage.serverId,
      hostInstanceId: storage.hostInstanceId,
      publish: (list, bindingsChanged) =>
        input.eventBus.publish({
          channel: "openducktor://runners-changed",
          payload: { ...list, bindingsChanged },
        }),
      notify: (runnerId) => peers.notify({ type: "registration", runnerId }),
    });
    const calls = createServerRunnerPorts(createRoutedRunnerCalls(runners.registry));
    const sharedSettings = {
      ...calls.runnerSettings,
      readValues: shareRunnerReads(calls.runnerSettings.readValues()),
    };
    const runner = {
      ...calls,
      sessionFolders: withRunnerNames(calls.sessionFolders, runners.registry),
      runnerSettings: {
        ...calls.runnerSettings,
        readInventory: readRunnerInventory(runners.registry, sharedSettings),
        viewInventory: viewRunnerInventory(
          runners.registry,
          sharedSettings,
          () => runners.publishBindings(),
          (error) => input.onBackgroundFailure(toHostOperationError(error, "runnerSettings.view")),
        ),
      },
    };
    // A saved setting is durable before the runner applies it, so a failed push does not fail
    // the save.
    const observeBinding: SettingsConfigPort = {
      ...storage.settingsConfig,
      applyConfigChange: (change, ids, additions) =>
        storage.settingsConfig.applyConfigChange(change, ids, additions).pipe(
          Effect.tap(() =>
            additions?.binding
              ? peers.notify({ type: "binding", ...additions.binding }).pipe(
                  Effect.andThen(runners.publishBindings()),
                  Effect.catch((error) =>
                    input.onBackgroundFailure(toHostOperationError(error, "runner.binding")),
                  ),
                )
              : Effect.void,
          ),
        ),
    };
    const reportPush = (error: HostError) =>
      input.onBackgroundFailure(toHostOperationError(error, "runnerSettings.apply"));
    const settingsConfig = withGlobalConfigCommit(observeBinding, (committed) =>
      runners.registry.list().pipe(
        Effect.flatMap(({ runners: rows }) =>
          Effect.forEach(
            rows.filter((row) => row.status === "online"),
            ({ runnerId, kind }) => {
              const push = observeOnlineRunner(
                runners.registry,
                { runnerId },
                runner.runnerSettings.applyRunnerSettings(committed),
              ).pipe(Effect.catch(reportPush));
              // A save does not wait for another computer. A runner gets the settings at each connection.
              return kind === "embedded" ? push : Effect.asVoid(Effect.forkDetach(push));
            },
            { concurrency: "unbounded", discard: true },
          ),
        ),
        Effect.catch(reportPush),
      ),
    );
    const ports: NodeServerPorts = {
      ...storage,
      settingsConfig,
      workspaceWorkflows: withRepositoryWorkflows(workspaceWorkflowStore, {
        settingsConfig,
        checkouts: runner.checkouts,
        repositoryFiles: runner.repositoryFiles,
      }),
      runner,
      runners,
      peers,
    };
    const gitProviders = yield* createNodeGitProviderComposition({
      gitProviderFetch: input.gitProviderFetch,
      hostDatabase: storage.taskDatabase,
      readOnlineFolders: readOnlineFolders(runner.runnerSettings),
      configDir: storage.configDir.root,
      headless: storage.secrets,
      gitPort: runner.git,
      processEnv: storage.startupEnv,
      eventBus: input.eventBus,
      systemCommands: storage.systemCommands,
      toolDiscovery: storage.toolDiscovery,
    });
    return { ports, gitProviders };
  });
