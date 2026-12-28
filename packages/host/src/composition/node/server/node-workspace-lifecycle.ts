import { Effect } from "effect";
import {
  onlineCheckoutIds,
  withRunner,
  type RunnerRegistryPort,
} from "../../../ports/runner-registry-port";
import type { ServerRunnerPorts } from "../../../adapters/runner-link/server-side/remote-runner-ports";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { TaskSessionLifecycleCoordinator } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { createWorkspaceActivityInspector } from "../../../application/workspaces/workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { createWorkspaceLifecycleService } from "../../../application/workspaces/workspace-lifecycle-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { NodeGitlabComposition } from "./git-provider-composition";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import { createNodeWorkspaceStorageRemoval } from "./node-workspace-storage-removal";

export const createNodeWorkspaceLifecycle = ({
  registry,
  onRemoved,
  runner,
  onWorkspaceReopened,
  subagents,
  agentSessionLiveStateService,
  hasUnresolvedHandoff,
  workspaceAdmissionService,
  settingsConfig,
  assets,
  azureDevOpsConnection,
  gitlab,
  removeWorkspaceQueueAttachments,
  taskSessionLifecycleCoordinator,
  workspaceSettingsService,
}: {
  registry: RunnerRegistryPort;
  onRemoved(workspaceId: string): Effect.Effect<void>;
  runner: ServerRunnerPorts;
  onWorkspaceReopened: Parameters<typeof createWorkspaceLifecycleService>[0]["onWorkspaceReopened"];
  subagents: Pick<
    import("../../../application/subagents/subagent-coordinator").SubagentCoordinator,
    "hasWork" | "withOwnerCleanup" | "evict"
  >;
  agentSessionLiveStateService: Pick<AgentSessionLiveControlPort, "list" | "releaseSession">;
  hasUnresolvedHandoff: (workspaceId: string) => boolean;
  workspaceAdmissionService: WorkspaceAdmissionService;
  settingsConfig: SettingsConfigPort;
  assets: NodeTaskAssetServices;
  azureDevOpsConnection: AzureDevOpsConnectionPort | undefined;
  gitlab: NodeGitlabComposition;
  removeWorkspaceQueueAttachments: Parameters<
    typeof createNodeWorkspaceStorageRemoval
  >[0]["removeWorkspaceQueueAttachments"];
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  workspaceSettingsService: WorkspaceSettingsService;
}) =>
  createWorkspaceLifecycleService({
    onRemoved,
    owners: (workspaceId, scope) =>
      Effect.gen(function* () {
        const bindings =
          scope === "online"
            ? (yield* onlineCheckoutIds(registry, workspaceId)).map((runnerId) => ({
                workspaceId,
                runnerId,
              }))
            : yield* registry.listBindings({ workspaceId });
        return yield* Effect.forEach(bindings, (binding) =>
          Effect.map(registry.resolve(binding), (connection) => ({
            runnerId: binding.runnerId,
            run: <A, E, R>(work: Effect.Effect<A, E, R>) => withRunner(connection, work),
          })),
        );
      }),
    onWorkspaceReopened,
    activity: createWorkspaceActivityInspector({
      subagents,
      runnerId: runner.runnerId,
      agentSessionLiveStateService,
      terminalService: runner.workspaceTools.terminals,
    }),
    hasUnresolvedHandoff,
    admission: workspaceAdmissionService,
    gitPort: runner.git,
    filesystem: runner.filesystem,
    settingsConfig,
    storage: createNodeWorkspaceStorageRemoval({
      taskAssets: assets,
      azureDevOpsConnection,
      gitlabConnection: gitlab.connection,
      browserService: runner.browserTabs,
      sessionHtmlPreviewStore: runner.htmlPreviews,
      removeWorkspaceQueueAttachments,
    }),
    taskSessionLifecycleCoordinator,
    taskStore: assets.taskStore,
    branchClaims: runner.taskBranchClaims,
    checkouts: runner.checkouts,
    taskOwnership: assets.taskOwnership,
    workspaceSettingsService,
    worktreeRemoval: runner.taskCleanup,
  });
