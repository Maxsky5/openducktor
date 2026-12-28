import { Effect } from "effect";
import { readServerModelPreferences } from "../../../application/runtimes/runtime-model-selection";
import type { GitProviderFetch } from "../../../adapters/git-providers/git-provider-fetch";
import { createSqliteRuntimeProfileSessions } from "../../../adapters/sqlite/sqlite-runtime-profile-sessions";
import { withServerMessageQueues } from "../../../application/agent-sessions/server-message-queue-live";
import { sessionRolePolicyOf } from "../../../application/agent-sessions/session-role-policies";
import type { PrepareRolePolicy } from "../../../application/agent-sessions/task-session-operations";
import { resolveSessionMessageParts } from "../../../application/attachments/resolve-session-message-parts";
import {
  createAutopilotService,
  type AutopilotService,
} from "../../../application/autopilot/autopilot-service";
import { createNamingService } from "../../../application/naming/naming-service";
import { hasQueuedMessages } from "../../../application/agent-sessions/queued-messages";
import type { SessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import { openWorkspacesInEffectiveOrder } from "../../../application/workspaces/workspace-catalog-model";
import { openWorkspacePullRequestPass } from "../../../application/pull-requests/workspace-pull-request-pass";
import { createNodeSessionSnoozes } from "./node-session-snoozes";
import type { NotificationStream } from "../../../application/notifications/notification-stream";
import { createHostRuntimeSettingsService } from "../../../application/runtimes/host-runtime-service";
import type { TaskAssetReadService } from "../../../application/task-assets/task-asset-read-service";
import type { TaskEventPublicationReporter } from "../../../application/tasks/sync/task-sync-service";
import { createTaskSessionLifecycleCoordinator } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { createTaskWorktreeService } from "../../../application/tasks/worktrees/task-worktree-service";
import { createCheckoutSettingsReads } from "../../../application/workspaces/runner-settings-reads";
import {
  withTaskWorkflowSettings,
  type ReadWorkflowSettingsSource,
} from "../../../application/workspaces/task-workflow-settings";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import {
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { TaskEventStreamPort } from "../../../events/task-event-stream";
import {
  createEffectHostCommandRouter,
  type EffectHostCommandRouter,
} from "../../../interface/router/host-command-router";
import type { RunnerLinkServerSide } from "../../../ports/runner-link-channel-port";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { HostLifecycleLogger } from "../../host-lifecycle";
import { createHostRuntimeDefinitionsService } from "../shared/create-host-runtime-definitions-service";
import {
  createLiveSessionFaultLogger,
  defaultLifecycleLogger,
} from "../shared/node-host-lifecycle-logger";
import type { NodeGitProviderComposition } from "./git-provider-composition";
import { createNodeHostRouterLifecycle } from "./node-host-router-lifecycle";
import { createNodeSessionSnoozeEvents } from "./node-session-snooze-events";
import { createNodeNotificationServices } from "./node-notification-services";
import { createNodeServerHandlers } from "./node-server-handlers";
import { createNodeServerPorts, type NodeServerPorts } from "./node-server-ports";
import { createNodeHostCommandProgress } from "./node-session-startup-progress";
import { createNodeSessionLaunchControls } from "./node-session-launch-controls";
import { createNodeSessionMessageQueues } from "./node-session-message-queues";
import { createNodeSubagents } from "./node-subagents";
import type { NodeServerStorage } from "./node-shared-storage";
import { createNodeTaskAssetServices } from "./node-task-asset-services";
import { createNodeTaskSessionServices } from "./node-task-session-services";
import { createNodeWorkspaceLifecycle } from "./node-workspace-lifecycle";
import { createNodeWorkspaceProviderSetup } from "./node-workspace-provider-setup";
import { createNodeWorkspaceSessionPersistence } from "./node-workspace-session-persistence";
import { createNodeWorkspaceSessionServices } from "./node-workspace-session-services";
import {
  createWorkflowObservationInitializer,
  createWorkflowWorkspaceObservation,
  workflowShutdown,
} from "./workflow-workspace-observation";

/** The inputs of the host process that the server core reads. */
export type NodeServerCoreInput = {
  /** The fetch of the Azure DevOps and GitLab REST adapters. */
  gitProviderFetch?: GitProviderFetch | undefined;
  eventBus?: HostEventBusPort;
  lifecycleLogger?: HostLifecycleLogger;
  onBackgroundFailure(failure: HostOperationErrorAggregate): Effect.Effect<void, never>;
  taskEventPublicationReporter: TaskEventPublicationReporter;
  taskStore?: TaskStorePort;
};

/** The server core. The process root adds the runner parts that the transports reach directly. */
export type NodeServerCore = EffectHostCommandRouter & {
  readonly runnerFeatures: NodeServerPorts["runner"]["features"];
  readonly taskAssetReadService: TaskAssetReadService;
  readonly notificationStream: NotificationStream;
  readonly hostInstanceId: string;
  /** The remote control settings, which the shell's remote access keeps. */
  readonly hostSettings: Pick<
    WorkspaceSettingsService,
    "readRemoteAccessSettings" | "saveRemoteAccessSettings"
  >;
  readonly taskEventStream: TaskEventStreamPort;
  /** The handlers of the server end of the link: server requests, host events, and facts. */
  readonly side: RunnerLinkServerSide;
  /** Stops the host event forwarder of `side`. Call it after the runner link closed. */
  readonly closeHostEvents: () => void;
};

/**
 * The composition root of the server. It owns the task store, the workflows, and the clients, and
 * reaches the runner only through the server end of the runner link.
 */
export const createNodeServerCore = (
  input: NodeServerCoreInput,
  storage: NodeServerStorage,
  link: RunnerLinkPort,
) =>
  Effect.gen(function* () {
    const { ports, gitProviders } = yield* createNodeServerPorts(input, storage, link);
    return yield* Effect.try({
      try: () => buildNodeServerCore(input, ports, gitProviders),
      catch: (cause) => toHostOperationError(cause, "host.create-router"),
    });
  });

const buildNodeServerCore = (
  input: NodeServerCoreInput,
  ports: NodeServerPorts,
  gitProviders: NodeGitProviderComposition,
): NodeServerCore => {
  const { runner: runnerPorts, taskWorkflows, workspaceWorkflows, configDir } = ports;
  const { runnerId, rolePolicies, sessionFacts, git, filesystem, worktreeFiles } = runnerPorts;
  const { sessionMcp, checkoutReads, worktreeStart, sessionWorktrees, taskCleanup } = runnerPorts;
  const { azureDevOpsConnection, gitlab } = gitProviders;
  const live = withServerMessageQueues(
    runnerPorts.live,
    () => messageDelivery,
    (scope) => subagents.listRuns(scope),
  );
  const { terminals, attachments, queueAttachments } = runnerPorts.workspaceTools;
  const browserTabs = runnerPorts.browserTabs;
  const { eventBus, lifecycleLogger = defaultLifecycleLogger, onBackgroundFailure } = input;
  // The server decides the role policy of each live session; the runner keeps it.
  const prepareRolePolicy: PrepareRolePolicy = (scope) =>
    workspaceWorkflows.sessionTaskWorkflow(scope).pipe(
      Effect.mapError((cause) => toHostOperationError(cause, "session.role-policy")),
      Effect.flatMap((workflow) => sessionRolePolicyOf(workflow, scope)),
    );
  const readWorkflowSettings: ReadWorkflowSettingsSource = () =>
    workspaceWorkflows
      .settingsOwners()
      .pipe(Effect.mapError((cause) => toHostOperationError(cause, "settings.workflow-owners")));
  // Autopilot and the snoozes need the task services, so the settings and task hooks reach them
  // late.
  let autopilot: AutopilotService | undefined;
  let sessionSnoozes: SessionSnoozeService | undefined;
  const { settingsConfig, ...notificationComposition } = createNodeNotificationServices(
    withTaskWorkflowSettings(ports.settingsConfig, readWorkflowSettings),
    eventBus,
    (config) => {
      sessionSnoozes?.openWorkspacesChanged(
        openWorkspacesInEffectiveOrder(config).map(({ workspaceId }) => workspaceId),
      );
      return autopilot ? autopilot.configCommitted(config) : Effect.void;
    },
  );
  const profileSessions = createSqliteRuntimeProfileSessions({
    hostDatabase: ports.taskDatabase,
  });
  const setup = createNodeWorkspaceProviderSetup(
    { ...ports, settingsConfig },
    { ...input, gitlab },
    (workspaceId) => observeWorkflowWorkspace(workspaceId),
    readWorkflowSettings,
  );
  const { workspaceSettingsService, workspaceProviderSetup, workspaceAdmissionService } = setup;
  const assets = createNodeTaskAssetServices({
    configDir,
    contextManager: ports.taskDatabase,
    resolveTaskStoreAccess: workspaceAdmissionService.resolveTaskStoreAccess,
    configuredTaskStore: input.taskStore,
    onQueuesCleared: (result) => messageDelivery.evict(result),
    sessionEvents: { eventBus, runnerId, onSessionsCleared: (scope) => subagents.evict(scope) },
    isWorkspaceBlocked: workspaceAdmissionService.isWorkspaceBlocked,
    onBackgroundFailure,
    workspaceSettingsService,
  });
  const { startupSweep, taskAssetReadService, taskAssetStagingService, taskStore } = assets;
  const runtimeSettings = createHostRuntimeSettingsService({
    settingsChanges: runnerPorts.runtimeHost.settingsChanges,
    settingsService: workspaceSettingsService,
    profileSessions,
    onProfilesCommitted: runnerPorts.usage.syncCommittedProfiles,
  });
  const naming = createNamingService({
    settingsConfig,
    textGeneration: runnerPorts.runtimeHost.textGeneration,
  });
  const workspaceSessions = createNodeWorkspaceSessionPersistence({
    taskStore,
    stores: assets,
    settings: workspaceSettingsService,
    naming,
    checkoutReads,
    eventBus,
    faultLog: createLiveSessionFaultLogger(lifecycleLogger),
    updateRuntimeSessionTitle: live.updateSessionTitle,
    sessionMcp,
  });
  const runtimeDefinitionsService = createHostRuntimeDefinitionsService();
  // The server reaches the shared runtimes of the runner only through runner operations.
  const runtimeRegistry = runnerPorts.runtimes.registry;
  const messageDelivery = createNodeSessionMessageQueues({
    defaultPorts: ports,
    lifecycleLogger,
    workspaceAdmissionService,
    eventBus,
    onBackgroundFailure,
    attachments,
    queueAttachments,
    commands: () => agentSessionCommandService,
    subagents: {
      reopen: (ref) => subagents.queues.reopen(ref),
      hold: (key) => subagents.queues.hold(key),
      holdSteer: (key) => subagents.queues.holdSteer(key),
      queueChanged: (ref, paused) => subagents.queues.queueChanged(ref, paused),
    },
    send: (input, options) => launchControls.commands.sendUserMessage(input, options),
    runtimeRegistry,
    runtimeDefinitions: runtimeDefinitionsService,
    resolveSessionProfileId: live.resolveSessionProfileId,
  });
  const { runtimeAdmission, sessionImports, claudeSessionMetadata } = runnerPorts.sessionTools;
  const taskSessionLifecycleCoordinator = createTaskSessionLifecycleCoordinator(
    runnerPorts.runtimes.worktreeGates,
  );
  // The views of the server that show the checkouts read them with the runner values here.
  const checkoutSettings = createCheckoutSettingsReads(settingsConfig, runnerPorts.runnerSettings);
  const taskWorktreeService = createTaskWorktreeService({
    savedRepoConfigs: settingsConfig,
    worktreeReads: taskCleanup,
  });
  const agentSessionTurnStore = sessionFacts.withJournalTurnReads(assets.agentSessionTurnStore);
  const readModelPreferences = readServerModelPreferences(runnerPorts.runtimeProfiles);
  const taskSessions = createNodeTaskSessionServices({
    runnerId,
    taskBranchClaims: runnerPorts.taskBranchClaims,
    checkoutSettings,
    naming,
    runtimeAdmission,
    taskServiceInput: {
      terminalService: terminals,
      browserTabs,
      gitPort: git,
      taskGit: runnerPorts.taskGit,
      checkoutReads,
      worktreeStart,
      taskCleanup,
      gitProviderResolver: gitProviders.resolver,
      taskStore,
      taskWorkflows,
      workspaceWorkflows,
      filesystem,
      settingsConfig,
      taskWorktreeService,
      workspaceSettingsService,
      runtimeDefinitionsService,
      runtimeRegistry,
      worktreeFiles,
      taskSessionLifecycleCoordinator,
    },
    eventServiceInput: {
      acceptNotificationInput: (event) => {
        notificationComposition.acceptTask(event);
        sessionSnoozes?.acceptTask(event);
      },
      notifyAutoCloseBlocked: notificationComposition.acceptAutoCloseBlocked,
      openPullRequestPass: (workspaceId) =>
        openWorkspacePullRequestPass(
          { gitProviderResolver: gitProviders.resolver, workspaceSettingsService },
          workspaceId,
        ),
      syncSessionPullRequests: (pass) => workspaceChats.sessionPullRequests.sync(pass),
      observeStatusChanges: (change) => autopilot?.observe(change),
      lifecycleLogger,
      onBackgroundFailure,
      taskEventPublicationReporter: input.taskEventPublicationReporter,
      workspaceSettingsService,
    },
    remoteFetch: runnerPorts.remoteFetch,
    mergeGit: runnerPorts.taskMergeGit,
    live,
    workspaceSessions,
    pauseForStop: messageDelivery.pauseForStop,
    deliveryOwnsSubmission: (target, id) =>
      messageDelivery.holdsSubmission(target, id) || subagents.ownsNotice(target, id),
    subagents: () => subagents,
    sessionMcp,
    savedSessions: { ...assets, agentSessionTurnStore },
    claudeSessionMetadata,
    readWorkflowRolePolicy: rolePolicies.read,
    prepareRolePolicy,
    workspaceWorkflows,
    workflowLibraryStore: ports.workflowLibraryStore,
    eventBus,
    workflowLaunch: {
      supportsSubagents: runnerPorts.features.subagents,
      readModelPreferences,
      messageDelivery,
      resolveParts: (parts) => resolveSessionMessageParts(parts, attachments),
      queryReads: runnerPorts.runtimes.queryReads,
    },
  });
  const observeWorkflowWorkspace = createWorkflowWorkspaceObservation(
    live,
    onBackgroundFailure,
    messageDelivery.runBackground,
    runnerId,
  );
  const { taskEventStream, taskService, taskSyncService, agentSessionCommandService } =
    taskSessions;
  const { subagents, drainSubagentWrites } = createNodeSubagents({
    runner: runnerPorts,
    taskSessions,
    assets,
    turns: agentSessionTurnStore,
    live,
    messages: messageDelivery,
    settings: workspaceSettingsService,
    settingsConfig,
    worktreeReads: taskSessionLifecycleCoordinator,
    observeWork: notificationComposition.acceptSubagentWork,
    log: createLiveSessionFaultLogger(lifecycleLogger),
    eventBus,
    onBackgroundFailure,
  });
  const workspaceLifecycleService = createNodeWorkspaceLifecycle({
    subagents,
    runner: runnerPorts,
    onWorkspaceReopened: observeWorkflowWorkspace,
    agentSessionLiveStateService: live,
    terminalService: terminals,
    hasUnresolvedHandoff: (workspaceId) =>
      agentSessionCommandService.handoff?.hasUnresolvedWorkspaceHandoff(workspaceId) === true,
    workspaceAdmissionService,
    git,
    settingsConfig,
    assets,
    azureDevOpsConnection,
    gitlab,
    browserService: browserTabs,
    htmlPreviews: { store: runnerPorts.htmlPreviews },
    removeWorkspaceMessageQueues: messageDelivery.removeWorkspace,
    taskSessionLifecycleCoordinator,
    workspaceSettingsService,
    worktreeRemoval: taskCleanup,
  });
  const notificationService = notificationComposition.attach({
    taskWorkflows,
    tasks: taskService,
    runnerId,
    live: runnerPorts.live,
    workspaceSessions: workspaceSessions.store,
  });
  sessionSnoozes = createNodeSessionSnoozes({
    store: assets.sessionSnoozes,
    tasks: taskService,
    workspaceSessions: workspaceSessions.store,
    sideChats: assets.sideChats,
    live: runnerPorts.live,
    runnerId,
    settingsConfig,
    eventBus,
    notifications: notificationService,
  });
  autopilot = createAutopilotService({
    publish: (payload) => eventBus?.publish({ channel: "openducktor://run-event", payload }),
    taskWorkflows,
    notifications: notificationService,
    settingsConfig,
    onBackgroundFailure,
    tasks: taskService,
    mutations: taskSyncService,
    workflowLaunch: taskSessions.workflowLaunchService,
  });
  const workspaceChats = createNodeWorkspaceSessionServices({
    queries: taskSessions.agentRuntimeQueries,
    readModelPreferences,
    subagents,
    runnerId,
    naming,
    terminalService: terminals,
    browserTabs,
    lifecycle: taskSessionLifecycleCoordinator,
    ...workspaceSessions,
    taskOwnership: assets.taskOwnership,
    settings: workspaceSettingsService,
    runtime: runtimeRegistry,
    runtimeAdmission,
    live,
    commands: agentSessionCommandService,
    resolveParts: (parts) => resolveSessionMessageParts(parts, attachments),
    git,
    checkoutReads,
    worktreeStart,
    sessionWorktrees,
    filesystem,
    checkoutSettings,
    ownerPaths: taskCleanup,
    worktreeFiles,
    registry: sessionImports,
    eventBus,
    claudeSessionMetadata,
    sessionMcp,
    gitProviderResolver: gitProviders.resolver,
    hasQueuedMessages: (ref) => hasQueuedMessages(messageDelivery.listQueues, ref),
    settingsConfig,
    notifications: notificationService,
  });
  const launchControls = createNodeSessionLaunchControls(
    agentSessionCommandService,
    [taskSessions.workflowLaunchService, workspaceChats.workspaceSessionLaunchService],
    runnerPorts.live.revokeStaleWorkStarts,
    subagents.withDescendants,
  );
  const handlers = createNodeServerHandlers({
    ports,
    settingsConfig,
    gitProviders,
    assets,
    profileSessions,
    setupHandlers: setup.handlers,
    workspaceSettingsService,
    workspaceAdmissionService,
    workspaceLifecycleService,
    workspaceSessions,
    workspaceChats,
    taskSessions,
    taskWorktreeService,
    messageDelivery,
    subagents,
    launchCommands: { ...launchControls.commands, replyQuestion: subagents.replyQuestion },
    notificationService,
    sessionSnoozes,
    autopilot,
    runtimeDefinitionsService,
    runtimeSettings,
    eventBus,
    onBackgroundFailure,
  });
  const hostRouterLifecycle = createNodeHostRouterLifecycle({
    initializeAdmission: createWorkflowObservationInitializer(
      workspaceAdmissionService,
      workspaceSettingsService,
      live,
    ),
    shutdownWorkspaceImports: workspaceChats.workspaceSessionImports.shutdown,
    shutdownWorkspaceSessionPersistence: workspaceSessions.persistence.shutdown,
    drainSessionFacts: () =>
      sessionFacts
        .drainJournal()
        .pipe(Effect.ensuring(handlers.flushHostEvents()), Effect.ensuring(drainSubagentWrites())),
    shutdownSubagents: subagents.shutdown,
    shutdownSessionLaunches: () =>
      workflowShutdown(launchControls, agentSessionCommandService, taskSessions),
    shutdownMessageDeliveries: messageDelivery.shutdown,
    initializeMessageQueues: messageDelivery.initialize,
    unsubscribeImportCatalogs: workspaceChats.unsubscribeImportCatalogs,
    notifications: notificationService,
    sessionSnoozes: createNodeSessionSnoozeEvents(sessionSnoozes, eventBus),
    autopilot,
    assets,
    azureDevOpsConnection,
    workspaceProviderSetup,
    runner: runnerPorts.lifecycle,
    lifecycleLogger,
    startupSweep: () => startupSweep().pipe(Effect.andThen(gitlab.connection.sweep())),
    taskAssetStagingService,
    taskSyncService,
    mergeDetection: taskSessions.mergeDetection,
  });
  const router = createEffectHostCommandRouter({
    runnerId,
    initialize: hostRouterLifecycle.initialize,
    handlers: handlers.commands,
    ...createNodeHostCommandProgress(hostRouterLifecycle.dispose, {
      hostInstanceId: ports.hostInstanceId,
      eventBus,
      settings: workspaceSettingsService,
      taskWorkflows,
      taskReader: taskStore,
      finalize: live.finalizeStartupPreparation,
      runtime: runtimeRegistry,
      resolveSessionProfileId: live.resolveSessionProfileId,
    }),
  });
  return Object.assign(router, {
    hostInstanceId: ports.hostInstanceId,
    runnerFeatures: runnerPorts.features,
    hostSettings: workspaceSettingsService,
    taskAssetReadService,
    taskEventStream,
    notificationStream: notificationService.stream,
    side: handlers.side,
    closeHostEvents: handlers.closeHostEvents,
  });
};
