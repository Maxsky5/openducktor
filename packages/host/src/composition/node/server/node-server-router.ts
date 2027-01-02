import { createTerminalRelay } from "../../../interface/runner-link/server/terminal-relay";
import { createRunnerResources } from "../../../interface/runner-link/server/runner-resources";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { createRunnerCommandAdmission } from "../../../interface/router/runner-command-admission";
import { createRemoteRunnerLifecycle } from "../../../adapters/runner-link/server-side/remote-runner-lifecycle";
import { createRemoteSessionFacts } from "../../../adapters/runner-link/server-side/remote-session-facts";
import { createNodeHostRouterLifecycle } from "./node-host-router-lifecycle";
import { createNodeSessionSnoozeEvents } from "./node-session-snooze-events";
import { createNodeServerHandlers, type NodeServerServices } from "./node-server-handlers";
import { createNodeHostCommandProgress } from "./node-session-startup-progress";
import { Effect } from "effect";
import { toHostOperationError } from "../../../effect/host-errors";
import { withRunner, type RunnerConnection } from "../../../ports/runner-registry-port";
import type { HostLifecycleLogger } from "../../host-lifecycle";
import { createRunnerGitRefreshService } from "../../../application/git/runner-git-refresh-service";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { NodeServerCore } from "./node-server-core-types";
import type { createNodeRunnerRecovery } from "./node-runner-recovery";
import type { createNodeWorkspaceProviderSetup } from "./node-workspace-provider-setup";
import {
  createWorkflowObservationInitializer,
  workflowShutdown,
} from "./workflow-workspace-observation";

type ServerRouter = {
  server: NodeServerCore;
  transfers: ReturnType<typeof createNodeServerHandlers>["transfers"];
};
export function createNodeServerRouter(
  services: NodeServerServices,
  {
    embedded,
    live,
    lifecycleLogger,
    workspaceProviderSetup,
    launchControls,
    drainSubagentWrites,
    reconcileStarts,
  }: {
    embedded: RunnerConnection | undefined;
    live: AgentSessionLiveControlPort;
    lifecycleLogger: HostLifecycleLogger;
    workspaceProviderSetup: ReturnType<
      typeof createNodeWorkspaceProviderSetup
    >["workspaceProviderSetup"];
    launchControls: Parameters<typeof workflowShutdown>[0];
    drainSubagentWrites: () => Effect.Effect<void>;
    reconcileStarts: ReturnType<typeof createNodeRunnerRecovery>["reconcileStarts"];
  },
): ServerRouter {
  const {
    ports,
    settingsConfig,
    logFailure,
    assets,
    gitProviders,
    taskSessions,
    workspaceChats,
    workspaceSessions,
    workspaceAdmissionService,
    workspaceSettingsService,
    subagents,
    messageDelivery,
    notificationService,
    sessionSnoozes,
    eventBus,
    autopilot,
    branchAutoUpdates,
  } = services;
  const { taskWorkflows, hostInstanceId, runner: runnerPorts } = ports;
  const { taskEventStream, agentSessionCommandService, taskSyncService } = taskSessions;
  const { taskAssetReadService, taskStore, taskAssetStagingService, startupSweep } = assets;
  const { azureDevOpsConnection, gitlab } = gitProviders;
  const runtimeRegistry = runnerPorts.runtimes.registry;
  const handlers = createNodeServerHandlers(services);
  // Saved data stays available when the embedded journal cannot replay. Its machine work must wait.
  const embeddedReady = () =>
    embedded && ports.runners.registry.isCurrent(embedded) ? embedded : undefined;
  const embeddedLifecycle = embedded ? createRemoteRunnerLifecycle(embedded.link.runner) : null;
  const runnerGitRefresh = createRunnerGitRefreshService({
    runners: ports.runners,
    runnerSettings: runnerPorts.runnerSettings,
    git: runnerPorts.git,
    remoteFetch: runnerPorts.remoteFetch,
    settingsConfig,
    logFailure,
  });
  const hostRouterLifecycle = createNodeHostRouterLifecycle({
    initializeAdmission: createWorkflowObservationInitializer(
      workspaceAdmissionService,
      live,
      ports.runners.registry,
    ),
    shutdownWorkspaceImports: workspaceChats.workspaceSessionImports.shutdown,
    shutdownWorkspaceSessionPersistence: workspaceSessions.persistence.shutdown,
    drainSessionFacts: () =>
      (embedded
        ? createRemoteSessionFacts(
            embedded.link.runner,
            embedded.link.awaitJournalApplied,
          ).drainJournal()
        : Effect.void
      ).pipe(Effect.ensuring(drainSubagentWrites())),
    shutdownSubagents: subagents.shutdown,
    shutdownSessionLaunches: () =>
      workflowShutdown(launchControls, agentSessionCommandService, taskSessions),
    shutdownMessageDeliveries: () => messageDelivery.shutdown(embedded?.authority.runnerId ?? null),
    initializeMessageQueues: () =>
      messageDelivery.initialize().pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const ready = embeddedReady();
            if (!ready) return Effect.void;
            const { runnerId } = ready.authority;
            return withRunner(
              ready,
              reconcileStarts(runnerId).pipe(
                Effect.andThen(messageDelivery.verifyRunner(runnerId)),
              ),
            ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "messageQueue.verify")));
          }),
        ),
      ),
    unsubscribeImportCatalogs: workspaceChats.unsubscribeImportCatalogs,
    notifications: notificationService,
    sessionSnoozes: createNodeSessionSnoozeEvents(sessionSnoozes, eventBus),
    autopilot,
    assets,
    azureDevOpsConnection,
    workspaceProviderSetup,
    runner: embeddedLifecycle && {
      ...embeddedLifecycle,
      start: () =>
        Effect.suspend(() => (embeddedReady() ? embeddedLifecycle.start() : Effect.void)),
    },
    lifecycleLogger,
    startupSweep: () =>
      startupSweep().pipe(
        Effect.andThen(handlers.transfers.recover()),
        Effect.andThen(gitlab.connection.sweep()),
      ),
    taskAssetStagingService,
    taskSyncService,
    mergeDetection: taskSessions.mergeDetection,
    runnerGitRefresh,
    branchAutoUpdates,
  });
  const router = createEffectHostCommandRouter({
    admit: createRunnerCommandAdmission({
      transferGuard: handlers.transfers.guard,
      registry: ports.runners.registry,
      owner: ports.owner,
      setupRunner: workspaceProviderSetup.setupRunner,
    }),
    initialize: hostRouterLifecycle.initialize,
    handlers: handlers.commands,
    ...createNodeHostCommandProgress(hostRouterLifecycle.dispose, {
      hostInstanceId,
      eventBus,
      settings: workspaceSettingsService,
      taskWorkflows,
      taskReader: taskStore,
      finalize: live.finalizeStartupPreparation,
      runtime: runtimeRegistry,
      resolveSessionProfileId: live.resolveSessionProfileId,
    }),
  });
  const resources = createRunnerResources(ports.runners.registry);
  const server = Object.assign(router, {
    hostInstanceId,
    hostSettings: workspaceSettingsService,
    taskAssetReadService,
    taskEventStream,
    notificationStream: notificationService.stream,
    runners: ports.runners,
    createSide: handlers.createSide,
    openTerminalSession: createTerminalRelay(ports.runners),
    previewAttachment: resources.preview,
    streamMedia: resources.streamMedia,
    streamRunner: resources.streamRunner,
  });
  return { server, transfers: handlers.transfers };
}
