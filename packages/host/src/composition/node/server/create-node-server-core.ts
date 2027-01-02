import { createNodeServerRouter } from "./node-server-router";
import { createTaskRunnerAccess } from "../../../application/tasks/sync/task-sync-targets";
import { placementGuardKey } from "../../../application/tasks/worktrees/task-placement";
import type { NodeServerCoreInput } from "./node-server-core-types";
import { createQueueReleaseCheck } from "../../../application/agent-sessions/queue-release-check";
import {
  createRunOnRunner,
  CurrentRunner,
  selectedRunner,
  type RunnerConnection,
  type RunOnRunner,
} from "../../../ports/runner-registry-port";
import { createNodeRunnerRecovery } from "./node-runner-recovery";
import { createNodeRunnerRemoval } from "./node-runner-removal";
import { RUNNER_SUBAGENTS_CAPABILITY } from "@openducktor/contracts/runner-link";
import {
  createAutopilotLaunch,
  createAutopilotRunner,
} from "../../../application/autopilot/autopilot-runner";
import { Effect } from "effect";
import { createSqliteRuntimeProfileSessions } from "../../../adapters/sqlite/sqlite-runtime-profile-sessions";
import { createNodeModelSettings } from "./create-node-model-settings";
import { withServerMessageQueues } from "../../../application/agent-sessions/server-message-queue-live";
import { sessionRolePolicyOf } from "../../../application/agent-sessions/session-role-policies";
import type { PrepareRolePolicy } from "../../../application/agent-sessions/task-session-operations";
import { resolveSessionMessageParts } from "../../../application/attachments/resolve-session-message-parts";
import {
  createAutopilotService,
  type AutopilotService,
} from "../../../application/autopilot/autopilot-service";
import { createNodeBranchAutoUpdates } from "./node-branch-auto-updates";
import { createNamingService } from "../../../application/naming/naming-service";
import { hasQueuedMessages } from "../../../application/agent-sessions/queued-messages";
import type { SessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import { openWorkspacesInEffectiveOrder } from "../../../application/workspaces/workspace-catalog-model";
import { openPullRequestSync } from "../../../application/tasks/sync/pull-request-sync-target";
import { createNodeSessionSnoozes } from "./node-session-snoozes";
import { createHostRuntimeSettingsService } from "../../../application/runtimes/host-runtime-service";
import { createTaskSessionLifecycleCoordinator } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { createTaskWorktreeService } from "../../../application/tasks/worktrees/task-worktree-service";
import { createCheckoutSettingsReads } from "../../../application/workspaces/runner-settings-reads";
import { createOpenSessionWorkspaceReader } from "../../../application/workspaces/workspace-session-runtime-owners";
import {
  withTaskWorkflowSettings,
  type ReadWorkflowSettingsSource,
} from "../../../application/workspaces/task-workflow-settings";
import { createUnusedConnectionRemoval } from "../../../application/workspaces/unused-folder-connections";
import { toHostOperationError } from "../../../effect/host-errors";
import { createRuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import {
  createFailureLog,
  createLiveSessionFaultLogger,
  defaultLifecycleLogger,
} from "../shared/node-host-lifecycle-logger";
import type { NodeGitProviderComposition } from "./git-provider-composition";
import { createNodeNotificationServices } from "./node-notification-services";
import { createNodeServerPorts, type NodeServerPorts } from "./node-server-ports";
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
import { createWorkflowWorkspaceObservation } from "./workflow-workspace-observation";

/** The server owns the task store, workflows, and clients. It reaches the runner through the link. */
export const createNodeServerCore = (
  input: NodeServerCoreInput,
  storage: NodeServerStorage,
  peers: NodeServerPorts["peers"],
  embedded?: RunnerConnection,
) =>
  Effect.gen(function* () {
    const { ports, gitProviders } = yield* createNodeServerPorts(input, storage, peers);
    return yield* Effect.try({
      try: () => buildNodeServerCore(input, ports, gitProviders, embedded),
      catch: (cause) => toHostOperationError(cause, "host.create-router"),
    });
  });

const buildNodeServerCore = (
  input: NodeServerCoreInput,
  ports: NodeServerPorts,
  gitProviders: NodeGitProviderComposition,
  embedded?: RunnerConnection,
) => {
  const { runner: runnerPorts, taskWorkflows, workspaceWorkflows, configDir } = ports;
  const { rolePolicies, sessionFacts, git, filesystem, worktreeFiles, browserTabs } = runnerPorts;
  const { sessionMcp, checkoutReads, worktreeStart, sessionWorktrees, taskCleanup } = runnerPorts;
  const { azureDevOpsConnection, gitlab } = gitProviders;
  const live = withServerMessageQueues(
    runnerPorts.live,
    () => messageDelivery,
    (scope) => subagents.listRuns(scope),
  );
  const { terminals, attachments, queueAttachments } = runnerPorts.workspaceTools;
  const { eventBus, lifecycleLogger = defaultLifecycleLogger, onBackgroundFailure } = input;
  const logFailure = createFailureLog(lifecycleLogger, onBackgroundFailure);
  const removeUnusedConnections = createUnusedConnectionRemoval({
    connection: azureDevOpsConnection,
    readInventory: runnerPorts.runnerSettings.readInventory,
    logFailure,
  });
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
  // Settings hooks reach autopilot, snoozes, and branch updates after task services start.
  let autopilot: AutopilotService | undefined;
  let sessionSnoozes: SessionSnoozeService | undefined;
  let branchAutoUpdates: ReturnType<typeof createNodeBranchAutoUpdates> | undefined;
  const { settingsConfig, ...notificationComposition } = createNodeNotificationServices(
    withTaskWorkflowSettings(ports.settingsConfig, readWorkflowSettings),
    eventBus,
    (config) => {
      sessionSnoozes?.openWorkspacesChanged(
        openWorkspacesInEffectiveOrder(config).map(({ workspaceId }) => workspaceId),
      );
      branchAutoUpdates?.settingsChanged();
      return autopilot ? autopilot.configCommitted(config) : Effect.void;
    },
  );
  const profileSessions = createSqliteRuntimeProfileSessions({ hostDatabase: ports.taskDatabase });
  const { modelSettings, ...modelReads } = createNodeModelSettings(ports, runnerPorts, eventBus);
  const setup = createNodeWorkspaceProviderSetup(
    { ...ports, settingsConfig },
    { ...input, gitlab, removeUnusedConnections, modelSettings, logFailure },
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
    sessionEvents: { eventBus, onSessionsCleared: (scope) => subagents.evict(scope) },
    isWorkspaceBlocked: workspaceAdmissionService.isWorkspaceBlocked,
    onBackgroundFailure,
    workspaceSettingsService,
  });
  const { taskStore } = assets;
  const runtimeSettings = createHostRuntimeSettingsService({
    settingsChanges: runnerPorts.runtimeHost.settingsChanges,
    settingsService: workspaceSettingsService,
    profileSessions,
    onProfilesCommitted: runnerPorts.usage.syncCommittedProfiles,
  });
  const naming = createNamingService({
    settingsConfig,
    textGeneration: modelReads.textGeneration,
  });
  const workspaceSessions = createNodeWorkspaceSessionPersistence({
    taskStore,
    stores: assets,
    settings: workspaceSettingsService,
    readOpenWorkspace: createOpenSessionWorkspaceReader(settingsConfig, ports.runners.registry),
    naming,
    checkoutReads,
    eventBus,
    faultLog: createLiveSessionFaultLogger(lifecycleLogger),
    updateRuntimeSessionTitle: live.updateSessionTitle,
    sessionMcp,
  });
  const runtimeDefinitionsService = createRuntimeDefinitionsService();
  const runtimeRegistry = runnerPorts.runtimes.registry;
  const onRunner = createRunOnRunner(ports.runners.registry);
  const agentSessionTurnStore = sessionFacts.withJournalTurnReads(assets.agentSessionTurnStore);
  const messageDelivery = createNodeSessionMessageQueues({
    checkRelease: createQueueReleaseCheck({
      live,
      turns: agentSessionTurnStore,
      history: (target, id) => taskSessions.readVerificationHistory(target, id),
    }),
    tryGuard: ports.peers.tryGuard,
    onRunner,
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
    worktreeReads: {
      // Admission pins the saved or pending owner. There is no worktree before placement.
      readTaskWorktree: (ref) =>
        Effect.flatMap(CurrentRunner, (owner) =>
          owner ? taskCleanup.readTaskWorktree(ref) : Effect.succeed(null),
        ),
    },
  });
  const taskRunners = createTaskRunnerAccess(ports.runners.registry);
  const taskSessions = createNodeTaskSessionServices({
    placement: {
      tryGuard: ports.peers.tryGuard,
      inspect: runnerPorts.inspectPlacement,
      notify: (target) => ports.peers.notify({ type: "placement", ...target }),
    },
    taskBranchClaims: runnerPorts.taskBranchClaims,
    checkoutSettings,
    naming,
    runtimeAdmission,
    taskServiceInput: {
      ...taskRunners,
      requireTaskNotMoving: assets.transfers.requireTaskNotMoving,
      isPlacementActive: (task) => ports.peers.isGuardHeld(placementGuardKey(task)),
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
      taskSessionLifecycleCoordinator,
      runners: ports.runners.registry,
    },
    eventServiceInput: {
      acceptNotificationInput: (event) => {
        notificationComposition.acceptTask(event);
        sessionSnoozes?.acceptTask(event);
      },
      notifyAutoCloseBlocked: notificationComposition.acceptAutoCloseBlocked,
      openPullRequestPass: (workspaceId) =>
        openPullRequestSync(
          { workspaceId },
          {
            gitProviderResolver: gitProviders.resolver,
            workspaceSettingsService,
            syncTargets: taskRunners.syncTargets,
          },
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
    workflowLibraryStore: ports.workflowLibraryStore,
    eventBus,
    workflowLaunch: {
      supportsSubagents: Effect.map(selectedRunner, (connection) =>
        connection.capabilities.includes(RUNNER_SUBAGENTS_CAPABILITY),
      ),
      ...modelReads,
      messageDelivery,
      resolveParts: (parts) => resolveSessionMessageParts(parts, attachments),
    },
  });
  const observeWorkflowWorkspace = createWorkflowWorkspaceObservation(
    live,
    onBackgroundFailure,
    messageDelivery.runBackground,
    ports.runners.registry,
  );
  const { taskService, taskSyncService, agentSessionCommandService } = taskSessions;
  // Work triggered by recovery must wait for the runner to come online. It runs only once.
  const afterRecovery: RunOnRunner = (runnerId, work) =>
    ports.runners.awaitRecovery(runnerId).pipe(Effect.andThen(onRunner(runnerId, work)));
  const { subagents, drainSubagentWrites } = createNodeSubagents({
    onRunner: afterRecovery,
    runner: runnerPorts,
    taskSessions,
    assets,
    turns: agentSessionTurnStore,
    live,
    messages: messageDelivery,
    settings: workspaceSettingsService,
    settingsConfig,
    modelSettings,
    worktreeReads: taskSessionLifecycleCoordinator,
    observeWork: notificationComposition.acceptSubagentWork,
    log: createLiveSessionFaultLogger(lifecycleLogger),
    eventBus,
    onBackgroundFailure,
  });
  const workspaceLifecycleService = createNodeWorkspaceLifecycle({
    subagents,
    registry: ports.runners.registry,
    onRemoved: (workspaceId) => {
      subagents.evict({ workspaceId });
      messageDelivery.evictWorkspace(workspaceId);
      return ports.peers.notify({ type: "workspace_removed", workspaceId }).pipe(
        Effect.andThen(ports.runners.publishBindings()),
        Effect.asVoid,
        Effect.catch((cause) => logFailure(`Workspace removal notice: ${cause.message}`)),
      );
    },
    runner: runnerPorts,
    onWorkspaceReopened: observeWorkflowWorkspace,
    agentSessionLiveStateService: live,
    hasUnresolvedHandoff: (workspaceId) =>
      agentSessionCommandService.handoff?.hasUnresolvedWorkspaceHandoff(workspaceId) === true,
    workspaceAdmissionService,
    settingsConfig,
    assets,
    azureDevOpsConnection,
    gitlab,
    removeWorkspaceQueueAttachments: messageDelivery.removeWorkspace,
    taskSessionLifecycleCoordinator,
    workspaceSettingsService,
  });
  const notificationService = notificationComposition.attach({
    runner: runnerPorts,
    taskWorkflows,
    tasks: taskService,
    registry: ports.runners.registry,
    live: runnerPorts.live,
    workspaceSessions: workspaceSessions.store,
    readReply: (target, messageId) =>
      afterRecovery(target.runnerId, taskSessions.readSessionMessage(target, messageId)),
  });
  sessionSnoozes = createNodeSessionSnoozes({
    store: assets.sessionSnoozes,
    tasks: taskService,
    workspaceSessions: workspaceSessions.store,
    sideChats: assets.sideChats,
    live: runnerPorts.live,
    registry: ports.runners.registry,
    settingsConfig,
    eventBus,
    notifications: notificationService,
  });
  autopilot = createAutopilotService({
    runnerFor: createAutopilotRunner(ports.runners, taskStore, settingsConfig),
    publish: (payload) => eventBus.publish({ channel: "openducktor://run-event", payload }),
    taskWorkflows,
    notifications: notificationService,
    settingsConfig,
    onBackgroundFailure,
    tasks: taskService,
    mutations: taskSyncService,
    workflowLaunch: createAutopilotLaunch(
      ports.runners.registry,
      taskSessions.workflowLaunchService,
      (request) => transfers.holdAutomatic(request),
    ),
  });
  const workspaceChats = createNodeWorkspaceSessionServices({
    queries: taskSessions.agentRuntimeQueries,
    readModelPreferences: modelReads.readModelPreferences,
    subagents,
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
    runners: ports.runners.registry,
    sessionWorktrees,
    sessionFolders: runnerPorts.sessionFolders,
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
  const shared = {
    ports,
    settingsConfig,
    modelSettings,
    taskSessions,
    messageDelivery,
    eventBus,
    logFailure,
  };
  const runnerRemoval = createNodeRunnerRemoval({
    ...shared,
    removeUnusedConnections,
    subagents,
    notificationService,
    sessionSnoozes,
    autopilot,
  });
  branchAutoUpdates = createNodeBranchAutoUpdates({ ...shared, workspaceSettingsService });
  const { change, reconcileStarts, recover } = createNodeRunnerRecovery({
    ...shared,
    runnerRemoval,
    live,
    observeWorkflowWorkspace,
  });
  const { server, transfers } = createNodeServerRouter(
    {
      ...shared,
      mcpDelegation: input.mcpDelegation,
      gitProviders,
      assets,
      profileSessions,
      setupHandlers: setup.handlers,
      workspaceSettingsService,
      serverModelChoices: modelReads.serverModelChoices,
      workspaceAdmissionService,
      workspaceLifecycleService,
      workspaceSessions,
      workspaceChats,
      taskWorktreeService,
      subagents,
      launchCommands: { ...launchControls.commands, replyQuestion: subagents.replyQuestion },
      notificationService,
      sessionSnoozes,
      autopilot,
      branchAutoUpdates,
      runtimeDefinitionsService,
      runtimeSettings,
      runnerRemoval,
    },
    {
      embedded,
      live,
      lifecycleLogger,
      workspaceProviderSetup,
      launchControls,
      drainSubagentWrites,
      reconcileStarts,
    },
  );
  const recoverRunner: typeof recover = (link, flush) =>
    recover(link, flush).pipe(Effect.andThen(transfers.recover(link.authority.runnerId)));
  return { server, change, recover: recoverRunner };
};
