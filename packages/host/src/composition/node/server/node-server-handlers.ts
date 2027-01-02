import { toHostOperationError } from "../../../effect/host-errors";
import { createHash } from "node:crypto";
import { relayTransferItem } from "../../../interface/runner-link/server/transfer-relay";
import { runPreparation } from "../../../adapters/runner-link/server-side/remote-worktree-start";
import type { McpDelegationTools } from "../../../application/mcp/odt-mcp-bridge-tool-context";
import { createRunnerTransfers } from "../../../application/transfers/runner-transfers";
import { odtToolSupportOf } from "@openducktor/contracts/runner-link";
import { runnerFailure } from "../../../application/runners/runner-failure";
import { createOutageRecovery } from "../../../application/runners/outage-recovery";
import { type RunnerConnection, withRunner } from "../../../ports/runner-registry-port";
import {
  type AgentSessionLiveEnvelope,
  RELAYED_RUNNER_COMMANDS,
  type ServerRunRunnerCommandName,
} from "@openducktor/contracts";
import { SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { type HostOperationErrorAggregate, HostValidationError } from "../../../effect/host-errors";
import { createSavedOwnerResolver } from "../../../application/agent-sessions/saved-owner-resolver";
import type { AutopilotService } from "../../../application/autopilot/autopilot-service";
import { createBrowserOwnerAccess } from "../../../application/browser/browser-owner-access";
import { createTaskStoreDiagnosticsService } from "../../../application/diagnostics/system-diagnostics-service";
import { createOdtMcpServerTools } from "../../../application/mcp/odt-mcp-bridge-service";
import { createOdtWorkflowsServerTools } from "../../../application/mcp/workflows/odt-workflows-bridge-service";
import type { NotificationService } from "../../../application/notifications/notification-service";
import type { SessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import { isServerRecordChange } from "./node-session-snooze-events";
import type { HostRuntimeSettingsService } from "../../../application/runtimes/host-runtime-service";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { createTaskSessionStopService } from "../../../application/tasks/task-session-stop-service";
import type { TaskWorktreeService } from "../../../application/tasks/worktrees/task-worktree-service";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { openWorkspacesFromSnapshot } from "../../../application/workspaces/workspace-catalog-model";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createAgentRuntimeQueryCommandHandlers } from "../../../interface/commands/agent-runtime-query-command-handlers";
import {
  createAgentSessionLiveCommandHandlers,
  createSessionSnoozeCommandHandlers,
  createWorkflowLaunchCommandHandlers,
} from "../../../interface/commands/agent-session-live-command-handlers";
import { createAutopilotCommandHandlers } from "../../../interface/commands/autopilot-command-handlers";
import { createGitlabConnectionCommandHandlers } from "../../../interface/commands/gitlab-connection-command-handlers";
import { createNotificationCommandHandlers } from "../../../interface/commands/notification-command-handlers";
import { createRunnerResources } from "../../../interface/runner-link/server/runner-resources";
import { createUsageCommandHandlers } from "../../../interface/commands/usage-command-handlers";
import { createRunnerCommandHandlers } from "../../../interface/commands/runner-command-handlers";
import { createRuntimeCommandHandlers } from "../../../interface/commands/runtime-command-handlers";
import { createRuntimeDefinitionsCommandHandlers } from "../../../interface/commands/runtime-definitions-command-handlers";
import { createTaskAssetCommandHandlers } from "../../../interface/commands/task-asset-command-handlers";
import { createTaskCommandHandlers } from "../../../interface/commands/task-command-handlers";
import type { BranchAutoUpdateService } from "../../../application/git/branch-auto-update-service";
import { createBranchAutoUpdateCommandHandlers } from "../../../interface/commands/branch-auto-update-command-handlers";
import { createTaskMergeStatusCommandHandlers } from "../../../interface/commands/task-merge-status-command-handlers";
import { createTaskStoreCheckCommandHandlers } from "../../../interface/commands/task-store-check-command-handlers";
import { createTaskWorktreeCommandHandlers } from "../../../interface/commands/task-worktree-command-handlers";
import { createServerModelChoiceCommandHandlers } from "../../../interface/commands/server-model-choice-command-handlers";
import { createDraftReleaseAfterLaunchHandlers } from "../../../interface/commands/workspace-session-draft-command-handlers";
import { createWorkflowLibraryCommandHandlers } from "../../../interface/commands/workflow-library-command-handlers";
import { createWorkflowReadCommandHandlers } from "../../../interface/commands/workflow-read-command-handlers";
import { ownedRunnerCommandHandlers } from "../../../interface/runner-link/runner-command-owners";
import {
  operationResponder,
  refuseUnknownCommand,
} from "../../../interface/runner-link/runner-link-operations";
import { createLiveServerRequests } from "../../../interface/runner-link/server/live-server-requests";
import { createRunnerHostEventForwarder } from "../../../interface/runner-link/server/runner-host-events";
import { createRunnerInputScope } from "../../../interface/runner-link/server/runner-input-scope";
import { createMcpServerRequestHandlers } from "../../../interface/runner-link/server/mcp-server-requests";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import { createRuntimeHostServerRequests } from "../../../interface/runner-link/server/runtime-host-server-requests";
import { createRuntimeSettingsServerRequests } from "../../../interface/runner-link/server/runtime-settings-server-requests";
import { createServerReadRequests } from "../../../interface/runner-link/server/server-read-requests";
import type { ModelSettingsService } from "../../../application/models/model-settings-service";
import { createRepositoryModelReads } from "../../../application/models/repository-model-reads";
import type { ServerModelChoices } from "../../../application/runtimes/runtime-model-selection";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { createModelSettingsCommandHandlers } from "../../../interface/commands/model-settings-command-handlers";
import type { RunnerRemoval } from "../../../application/runners/runner-removal";
import type { RunnerLinkServerSide } from "../../../ports/runner-link-channel-port";
import type { RuntimeProfileSessionsPort } from "../../../ports/runtime-profile-store-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { NodeGitProviderComposition } from "./git-provider-composition";
import { createNodeGitProviderCommandHandlers } from "./node-git-provider-command-handlers";
import type { FailureLog } from "../shared/node-host-lifecycle-logger";
import type { NodeRoutines } from "./node-routines";
import { createNodeSessionDirectory } from "./node-session-directory";
import { stagedHandoffOwners } from "./node-runtime-handoff";
import type { NodeServerPorts } from "./node-server-ports";
import type { createNodeSessionMessageQueues } from "./node-session-message-queues";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import type { createNodeTaskSessionServices } from "./node-task-session-services";
import type { createNodeWorkspaceLifecycle } from "./node-workspace-lifecycle";
import type { createNodeWorkspaceProviderSetup } from "./node-workspace-provider-setup";
import type { createNodeWorkspaceSessionPersistence } from "./node-workspace-session-persistence";
import type { createNodeWorkspaceSessionServices } from "./node-workspace-session-services";
import { createNodeWorkspaceSettingsCommandHandlers } from "./node-workspace-settings-command-handlers";
import { createWorkflowOperationObserver } from "./workflow-workspace-observation";

/** The services of the server core that its client commands and its runner link end use. */
export type NodeServerServices = {
  readonly mcpDelegation?: McpDelegationTools | undefined;
  readonly ports: NodeServerPorts;
  readonly settingsConfig: SettingsConfigPort;
  readonly gitProviders: NodeGitProviderComposition;
  readonly assets: NodeTaskAssetServices;
  readonly profileSessions: RuntimeProfileSessionsPort;
  readonly setupHandlers: ReturnType<typeof createNodeWorkspaceProviderSetup>["handlers"];
  readonly workspaceSettingsService: WorkspaceSettingsService;
  readonly modelSettings: ModelSettingsService;
  readonly serverModelChoices: ServerModelChoices;
  readonly workspaceAdmissionService: WorkspaceAdmissionService;
  readonly workspaceLifecycleService: ReturnType<typeof createNodeWorkspaceLifecycle>;
  readonly workspaceSessions: ReturnType<typeof createNodeWorkspaceSessionPersistence>;
  readonly workspaceChats: ReturnType<typeof createNodeWorkspaceSessionServices>;
  readonly taskSessions: ReturnType<typeof createNodeTaskSessionServices>;
  readonly taskWorktreeService: TaskWorktreeService;
  readonly subagents: import("../../../application/subagents/subagent-coordinator").SubagentCoordinator;
  readonly messageDelivery: ReturnType<typeof createNodeSessionMessageQueues>;
  readonly launchCommands: Parameters<typeof createAgentSessionLiveCommandHandlers>[0];
  readonly notificationService: NotificationService;
  readonly sessionSnoozes: SessionSnoozeService;
  readonly routines: NodeRoutines;
  readonly autopilot: AutopilotService;
  readonly branchAutoUpdates: BranchAutoUpdateService;
  readonly runtimeDefinitionsService: RuntimeDefinitionsService;
  readonly runtimeSettings: HostRuntimeSettingsService;
  readonly runnerRemoval: RunnerRemoval;
  readonly eventBus: HostEventBusPort;
  readonly logFailure: FailureLog;
};

/**
 * The client command handlers of the server, and the server end of the runner link: the server
 * requests of the runner and its host events. The server runs the runner commands of
 * `SERVER_RUN_RUNNER_COMMANDS` and relays the runner commands of `RELAYED_RUNNER_COMMANDS`. The
 * relay of a draft release first waits for the launch of that draft.
 */
export const createNodeServerHandlers = (services: NodeServerServices) => {
  const { ports, settingsConfig, gitProviders, assets, taskSessions, workspaceSessions } = services;
  const { workspaceSettingsService, messageDelivery, notificationService, eventBus, subagents } =
    services;
  const { runner, taskWorkflows, workspaceWorkflows } = ports;
  const { taskService, agentSessionCommandService } = taskSessions;
  const sessionDirectory = createNodeSessionDirectory({
    registry: ports.runners.registry,
    eventBus,
    workspaceWorkflows,
    settingsConfig,
    readWorkflowRolePolicy: runner.rolePolicies.read,
    messageDelivery,
    filesystem: runner.filesystem,
    taskSessions,
    workspaceSessions: workspaceSessions.store,
    sideChats: assets.sideChats,
    live: runner.live,
    startChat: services.workspaceChats.workspaceSessionService.start,
  });
  const relayed = createRunnerCommandRelay(runner, RELAYED_RUNNER_COMMANDS);
  const transfers = createRunnerTransfers({
    store: assets.transfers,
    queues: messageDelivery,
    runBackground: (work) => messageDelivery.runBackground(work, "runner.transfer"),
    eventBus,
    runners: ports.runners,
    peers: ports.peers,
    live: runner.live,
    awaitJournal: runner.sessionFacts.awaitJournal,
    terminals: runner.workspaceTools.terminals,
    worktreeFiles: runner.worktreeFiles,
    worktreeGates: runner.runtimes.worktreeGates,
    subagents,
    workspaceSessions,
    settings: workspaceSettingsService,
    taskPlacement: taskSessions.taskPlacement,
    ownerReads: taskSessions.ownerReads,
    workflowLaunches: taskSessions.workflowLaunchService,
    chatLaunches: services.workspaceChats.workspaceSessionLaunchService,
    commands: {
      resumeSession: agentSessionCommandService.resumeSession,
      handoff: agentSessionCommandService.handoff,
      stopSession: services.launchCommands.stopSession,
    },
    queries: taskSessions.agentRuntimeQueries,
    reviewKey: (facts) => createHash("sha256").update(facts).digest("hex"),
    relay: relayTransferItem,
    prepare: (target, input) =>
      runPreparation(target.link.runner, "transfer.prepare", (onEvent) =>
        target.link.runner
          .invoke("transfer.prepare", input, { onEvent })
          .pipe(Effect.mapError((cause) => toHostOperationError(cause, "runner.transfer"))),
      ).pipe(Effect.asVoid),
  });
  const commands = {
    ...sessionDirectory.handlers,
    ...ownedRunnerCommandHandlers<ServerRunRunnerCommandName>()({
      workspace_stage_local_attachment: createRunnerResources(ports.runners.registry).stage,
      ...services.setupHandlers,
      ...services.workspaceChats.handlers,
      ...createModelSettingsCommandHandlers(
        services.modelSettings,
        createRepositoryModelReads({
          settingsConfig,
          registry: ports.runners.registry,
          settings: workspaceSettingsService,
        }),
      ),
      ...createNotificationCommandHandlers(notificationService),
      ...createAutopilotCommandHandlers(services.autopilot),
      ...services.routines.commandHandlers,
      ...createWorkflowLibraryCommandHandlers(taskSessions.workflowLibrary),
      ...createWorkflowReadCommandHandlers(workspaceWorkflows),
      ...createAgentSessionLiveCommandHandlers(
        { ...services.launchCommands, subagents },
        messageDelivery,
        services.sessionSnoozes,
      ),
      ...createSessionSnoozeCommandHandlers(services.sessionSnoozes),
      ...createWorkflowLaunchCommandHandlers(
        taskSessions.workflowLaunchService,
        services.sessionSnoozes,
      ),
      ...createAgentRuntimeQueryCommandHandlers(
        taskSessions.agentRuntimeQueries,
        subagents.project,
      ),
      ...createTaskAssetCommandHandlers(assets.taskAssetStagingService),
      ...createTaskCommandHandlers(taskService),
      ...createTaskMergeStatusCommandHandlers(taskSessions.mergeDetection),
      ...createBranchAutoUpdateCommandHandlers(services.branchAutoUpdates),
      ...createTaskWorktreeCommandHandlers(services.taskWorktreeService),
      ...createNodeGitProviderCommandHandlers({
        resolver: gitProviders.resolver,
        issueImportStore: assets.issueImportStore,
        taskReader: assets.taskStore,
        workflows: ports,
        taskSyncService: taskSessions.taskSyncService,
        workspaceSettingsService,
        azureDevOpsConnection: gitProviders.azureDevOpsConnection,
        azureAreaPaths: gitProviders.azureAreaPaths,
      }),
      ...createGitlabConnectionCommandHandlers({ connection: gitProviders.gitlab.connection }),
      ...createRuntimeDefinitionsCommandHandlers(services.runtimeDefinitionsService),
      ...createRuntimeCommandHandlers(
        createTaskSessionStopService({
          sessionControls: {
            read: runner.live.read,
            stopSession: services.launchCommands.stopSession,
            withDescendants: subagents.withDescendants,
            pauseForStop: messageDelivery.pauseForStop,
            stopDetached: runner.runtimes.registry.stopSession,
          },
          taskReader: assets.taskStore,
        }),
      ),
      ...createTaskStoreCheckCommandHandlers(createTaskStoreDiagnosticsService(assets.taskStore)),
      ...createRunnerCommandHandlers(
        { ...ports.runners.api, ...services.runnerRemoval },
        transfers.port,
      ),
      ...createUsageCommandHandlers({
        registry: ports.runners.registry,
        workspaceIds: () =>
          settingsConfig
            .readWorkspaceCatalogSnapshot()
            .pipe(Effect.map(({ workspaces }) => workspaces.map((row) => row.workspaceId))),
      }),
      ...createNodeWorkspaceSettingsCommandHandlers(
        workspaceSettingsService,
        services.runtimeSettings,
        {
          settingsConfig,
          ports,
          taskStore: assets.taskStore,
          workflowLibrary: taskSessions.workflowLibrary,
          eventBus,
          lifecycle: services.workspaceLifecycleService,
        },
      ),
    }),
    ...relayed,
    ...createServerModelChoiceCommandHandlers(relayed, services.serverModelChoices, (scope) =>
      workspaceSettingsService.getLocalRepoConfig(scope).pipe(
        Effect.flatMap(requireCheckout),
        Effect.map(({ repoPath }) => repoPath),
      ),
    ),
    // The server runs the launch of a draft, so it knows when the runner can release the tools.
    ...createDraftReleaseAfterLaunchHandlers(
      services.workspaceChats.workspaceSessionLaunchService,
      relayed.workspace_session_draft_release,
      services.logFailure,
    ),
  };
  const { sessionTools } = sessionDirectory;
  const outageRecovery = createOutageRecovery({
    awaitedTargets: (scope) => [
      ...sessionTools.awaitedTargets(scope),
      ...subagents.awaitedTargets(scope),
    ],
    continueSessions: subagents.recover,
    readHistory: (target) => taskSessions.readVerificationHistory(target, target.runtimeProfileId),
  });
  // The runner reads the caller chains from its live sessions; the server finds their saved
  // owners and checks browser tab owners.
  const createSide = (
    connection: RunnerConnection,
    reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>,
  ) => {
    const runnerId = connection.authority.runnerId;
    const runnerScope = createRunnerInputScope(connection, ports.runners.registry);
    const { authorize, boundWorkspaces, journaled } = runnerScope;
    const consumer = workspaceSessions.createFactConsumer(runner.sessionFacts.consumer);
    // The embedded runner has no outage: its link lives as long as the server.
    const recovery =
      connection.authority.kind === "remote"
        ? outageRecovery.forLink(runnerScope.isCurrent, reportFailure)
        : undefined;
    /** Gives each service the changes that the outage hid. Returns the changes for the subagents. */
    const readMissed = (changes: readonly AgentSessionLiveEnvelope[]) =>
      recovery && changes.some(({ type }) => type === "snapshot")
        ? Effect.forEach(changes, (change) =>
            Effect.gen(function* () {
              const missed = change.type === "snapshot" ? yield* recovery.recover(change) : null;
              if (!missed) return [change];
              notificationService.acceptOutageRecovery(missed);
              missed.changes.forEach(sessionTools.observeMissed);
              return missed.changes;
            }),
          ).pipe(Effect.map((read) => read.flat()))
        : Effect.succeed(changes);
    const savedOwners = createSavedOwnerResolver({
      runnerId,
      workspaceSettings: workspaceSettingsService,
      workspaceSessions: workspaceSessions.store,
      stagedOwners: (workspaceId) => stagedHandoffOwners(taskSessions, workspaceId, runnerId),
    });
    const observeWorkflowOperation = createWorkflowOperationObserver(
      agentSessionCommandService,
      (work) =>
        messageDelivery.runBackground(
          ports.runners
            .awaitOnline(connection)
            .pipe(
              Effect.flatMap((online) => (online ? withRunner(connection, work) : Effect.void)),
            ),
        ),
    );
    const hostEvents = createRunnerHostEventForwarder({
      scope: runnerScope,
      publish: (envelope) => {
        if (envelope.channel === "openducktor://agent-session-live-event") {
          notificationService.acceptLive(envelope.payload);
          if (!isServerRecordChange(envelope.payload))
            services.sessionSnoozes.acceptLive(envelope.payload);
        }
        eventBus.publish(envelope);
      },
      messageQueues: {
        listQueues: messageDelivery.listQueues,
        listRuns: subagents.listRuns,
        observeChanges: (changes, journaled) =>
          readMissed(changes).pipe(
            Effect.map(subagents.observe),
            Effect.andThen(() => messageDelivery.observeChanges(changes, journaled)),
          ),
      },
      confirmQueued: (envelope) =>
        Effect.gen(function* () {
          const { sideChats, handoff } = agentSessionCommandService;
          const confirmed = sideChats ? yield* sideChats.confirmQueued(envelope) : envelope;
          return handoff ? yield* handoff.projectEvent(confirmed) : confirmed;
        }),
      readDisabledModels: services.serverModelChoices.readDisabledModels,
      observeLive: (envelope) => {
        observeWorkflowOperation(envelope);
        if (envelope.type === "session_removed")
          workspaceSessions.persistence.forgetTitleSync(envelope.ref);
      },
      reportFailure,
    });
    const toolSupport = odtToolSupportOf(connection.capabilities);
    const side: RunnerLinkServerSide = {
      // The server runs no relayed command of a runner.
      responder: operationResponder(
        SERVER_REQUESTS,
        {
          ...createMcpServerRequestHandlers({
            bridgeService: createOdtMcpServerTools({
              taskWorkflows,
              workspaceWorkflows,
              savedOwners,
              sessionTools: services.mcpDelegation?.sessionTools ?? sessionTools,
              ...(toolSupport.subagents && {
                subagents: services.mcpDelegation?.subagents ?? {
                  ...subagents.tools,
                  odt_start_subagent: transfers.startSubagent,
                },
              }),
              taskAssetReadService: assets.taskAssetReadService,
              taskService,
              workspaceSettingsService,
              supportsRoutines: toolSupport.routines,
            }),
            routineTools: services.routines.tools,
            workflowsService: createOdtWorkflowsServerTools({
              workflowLibrary: taskSessions.workflowLibrary,
              workspaceSettingsService,
              savedOwners,
            }),
            savedOwners,
            browserOwners: createBrowserOwnerAccess({
              runnerId,
              settings: workspaceSettingsService,
              git: runner.git,
              tasks: assets.taskStore,
              workspaceSessions: workspaceSessions.store,
            }),
          }),
          ...createServerReadRequests(
            settingsConfig,
            assets,
            services.modelSettings,
            runnerId,
            boundWorkspaces,
          ),
          ...createRuntimeSettingsServerRequests(services.runtimeSettings, runnerId),
          ...createRuntimeHostServerRequests(() => agentSessionCommandService.handoff),
          ...createLiveServerRequests({
            toolSupport,
            readSessionRootRefs: workspaceSessions.readSessionRootRefs,
            workspaceWorkflows: {
              sessionTaskWorkflow: (scope) =>
                Effect.gen(function* () {
                  const owner = yield* ports.owner(scope);
                  if (owner !== runnerId) return yield* runnerFailure(runnerId, "runner_mismatch");
                  return yield* workspaceWorkflows.sessionTaskWorkflow(scope);
                }),
            },
            profiles: services.profileSessions,
            admission: services.workspaceAdmissionService,
            promptSettings: taskSessions.turnPreparation.promptSettings,
            // Native history verification needs runtime adapters during recovery. Automatic
            // continuation must wait until both the journal and the live snapshot agree.
            resumeSession: (intent) =>
              Effect.gen(function* () {
                if (!(yield* ports.runners.awaitOnline(connection)))
                  return yield* runnerFailure(runnerId, "runner_recovering");
                if (subagents.stopped(intent))
                  return yield* new HostValidationError({
                    field: "session",
                    message: "This session was stopped. Resume it explicitly before starting work.",
                  });
                return yield* agentSessionCommandService.resumeSession(intent);
              }),
            readAutoResumeEnabled: () =>
              settingsConfig
                .readGlobalConfig()
                .pipe(Effect.map((config) => config.chat.autoResumeAfterUsageLimits)),
            listOpenWorkspaceIds: () =>
              Effect.all([settingsConfig.readWorkspaceCatalogSnapshot(), boundWorkspaces()]).pipe(
                Effect.map(([snapshot, allowed]) =>
                  openWorkspacesFromSnapshot(snapshot)
                    .map(({ workspaceId }) => workspaceId)
                    .filter((id) => allowed.has(id)),
                ),
              ),
          }),
        },
        refuseUnknownCommand,
        (_name, args, work) => withRunner(connection, authorize(args).pipe(Effect.andThen(work))),
      ),
      onHostEvent: hostEvents.onHostEvent,
      onHostEventBatch: hostEvents.onHostEventBatch,
      applySessionFact: consumer.forRunner({
        connection,
        authorize,
        journal: journaled ? ports.journal : undefined,
        delivery: messageDelivery,
        sideChats: agentSessionCommandService.sideChats,
        peers: ports.peers,
        committed: recovery?.committed,
      }),
    };
    let closed = false;
    return {
      side,
      flushEvents: hostEvents.flush,
      closeHostEvents: () => {
        if (closed) return;
        closed = true;
        if (runnerScope.isCurrent()) messageDelivery.holdRunner(runnerId);
        Effect.runFork(services.workspaceChats.workspaceSessionImports.releaseRunner(connection));
        hostEvents.close();
      },
    };
  };
  return { commands, createSide, transfers };
};
