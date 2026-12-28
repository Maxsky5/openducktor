import { createRuntimeHistoryInput } from "../../../application/runtimes/session-runtime-policy";
import type { AgentMessageTarget } from "@openducktor/contracts";
import { createTaskPlacement } from "../../../application/tasks/worktrees/task-placement";
import { selectedRunnerId } from "../../../ports/runner-registry-port";
import { randomUUID } from "node:crypto";
import { createSessionGoalRules } from "../../../application/agent-sessions/session-goal-rules";
import { createWorkflowReads } from "../../../application/tasks/workflow-reads";
import { agentSessionRefKey } from "@openducktor/core";
import { createTaskWorkflowSessionFork } from "../../../application/agent-sessions/task-workflow-session-fork";
import { createTaskSessionOperations } from "../../../application/agent-sessions/task-session-operations";
import { createRuntimeTaskActivityGuard } from "../../../application/tasks/runtime-task-activity-guard";
import {
  createAgentRuntimeQueryService,
  type AgentRuntimeQueryDependencies,
} from "../../../application/runtimes/agent-runtime-query-service";
import { createWorkflowLaunchService } from "../../../application/agent-sessions/workflow-launch-service";
import { createGitProviderService } from "../../../application/git/git-provider-service";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { PrepareRolePolicy } from "../../../application/agent-sessions/task-session-operations";
import { createAgentSessionCommandService } from "../../../application/agent-sessions/agent-session-command-service";
import type { AgentSessionOperationPolicy } from "../../../application/agent-sessions/agent-session-operation-policy";
import { Effect } from "effect";
import { toHostOperationError } from "../../../effect/host-errors";
import type { CreateTaskServiceInput } from "../../../application/tasks/task-service";
import type { NamingService } from "../../../application/naming/naming-service";
import { createTaskServiceWithMutationProgress } from "../../../application/tasks/task-service";
import { createTaskSessionStartPreparationService } from "../../../application/tasks/worktrees/task-session-start-preparation-service";
import { createNodeTaskEventServices } from "./node-task-event-services";
import { createTaskWorktreeOwnerReader } from "../../../application/workspaces/task-worktree-owner-reader";
import type { ClaudeSessionMetadataPort } from "../../../ports/claude-session-metadata-port";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { CheckoutSettingsReads } from "../../../ports/settings-config-port";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import {
  createTaskMergeDetectionService,
  type CreateTaskMergeDetectionServiceInput,
} from "../../../application/tasks/merge-detection/task-merge-detection-service";
import { createSessionTurnPreparation } from "../../../application/agent-sessions/session-turn-preparation";
import { createHostOperationWorkers } from "../../../effect/host-operation-workers";
import { composeRuntimeHandoff } from "./node-runtime-handoff";
import { digestHandoffPrefix } from "../shared/handoff-prefix-digest";
import type { SessionMcpService } from "../../../application/agent-assets/session-mcp-service";
import { projectSavedHandoffHistory } from "../../../application/agent-sessions/runtime-handoff-history";
import type { WorkspaceSessionUpdatedPublisher } from "../../../application/workspaces/workspace-session-persistence-callbacks";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { WorkflowLibraryStorePort } from "../../../ports/workflow-library-store-port";
import { createNodeWorkflowLibraryService } from "./node-workflow-library-composition";

type TaskServiceInput = Omit<
  Parameters<typeof createTaskServiceWithMutationProgress>[0],
  "taskActivityGuard" | "taskBranchClaims" | "reconcileForReset"
> &
  Required<
    Pick<
      CreateTaskServiceInput,
      | "taskSessionLifecycleCoordinator"
      | "workspaceSettingsService"
      | "taskWorktreeService"
      | "gitPort"
      | "taskGit"
      | "checkoutReads"
      | "worktreeStart"
      | "taskCleanup"
      | "runtimeDefinitionsService"
      | "runtimeRegistry"
      | "gitProviderResolver"
      | "settingsConfig"
      | "worktreeFiles"
    >
  >;

export const createNodeTaskSessionServices = ({
  taskServiceInput,
  eventServiceInput,
  remoteFetch,
  mergeGit,
  live,
  placement,
  taskBranchClaims,
  checkoutSettings,
  runtimeAdmission,
  workspaceSessions: {
    persistence: repositoryPolicy,
    reportRenameFailure,
    readSessionRootRefs: readSavedRoots,
    publishUpdated,
  },
  naming,
  workflowLaunch,
  pauseForStop,
  deliveryOwnsSubmission,
  subagents,
  savedSessions,
  claudeSessionMetadata,
  prepareRolePolicy,
  readWorkflowRolePolicy,
  workspaceWorkflows,
  workflowLibraryStore,
  eventBus,
  sessionMcp,
}: {
  workspaceWorkflows: import("../../../ports/task-workflow-port").WorkspaceWorkflowPort;
  workflowLibraryStore: WorkflowLibraryStorePort;
  eventBus: HostEventBusPort | undefined;
  prepareRolePolicy: PrepareRolePolicy;
  readWorkflowRolePolicy: import("../../../adapters/runner-link/server-side/remote-role-policies").RemoteRolePolicies["read"];
  taskServiceInput: TaskServiceInput;
  eventServiceInput: Omit<
    Parameters<typeof createNodeTaskEventServices>[0],
    "baseTaskService" | "taskWorkflows" | "mergeDetection" | "settingsConfig"
  >;
  remoteFetch: CreateTaskMergeDetectionServiceInput["remoteFetch"];
  /** The Git steps of the merge detection passes, through runner operations. */
  mergeGit: CreateTaskMergeDetectionServiceInput["mergeGit"];
  /** The live sessions of the runner, through runner operations. */
  live: AgentSessionLiveControlPort;
  placement: Omit<Parameters<typeof createTaskPlacement>[0], "store" | "sync">;
  taskBranchClaims: TaskBranchClaimsPort;
  /** The settings with the checkouts of the runner, for the owners of a worktree. */
  checkoutSettings: CheckoutSettingsReads;
  runtimeAdmission: import("../../../ports/runtime-admission-port").RuntimeAdmissionPort;
  /** The workspace session composition. */
  workspaceSessions: {
    persistence: AgentSessionOperationPolicy;
    reportRenameFailure: import("../../../application/workspaces/workspace-session-persistence-callbacks").WorkspaceSessionRenameFailureReporter;
    publishUpdated: WorkspaceSessionUpdatedPublisher;
    readSessionRootRefs: Parameters<
      typeof createAgentSessionCommandService
    >[0]["readSessionRootRefs"];
  };
  naming: NamingService;
  workflowLaunch: Pick<
    Parameters<typeof createWorkflowLaunchService>[0],
    "resolveParts" | "readModelPreferences" | "supportsSubagents"
  > & {
    /** The message queues of the server. Queued messages also block a runtime handoff. */
    messageDelivery: Pick<
      ReturnType<typeof import("./node-message-delivery").createNodeMessageDelivery>,
      "submit" | "listQueues" | "runBackground" | "matchingSubmission" | "recordReceipt"
    >;
    /** The runtime query reads of the runner, through runner operations. */
    queryReads: AgentRuntimeQueryDependencies["reads"];
  };
  pauseForStop: Parameters<typeof createAgentSessionCommandService>[0]["pauseForStop"];
  subagents: () => Pick<
    import("../../../application/subagents/subagent-coordinator").SubagentCoordinator,
    | "hasWork"
    | "family"
    | "onInputIssued"
    | "withOwnerCleanup"
    | "prepareSubagent"
    | "prepareHandoff"
    | "rebind"
  >;
  deliveryOwnsSubmission: NonNullable<
    Parameters<typeof createAgentSessionCommandService>[0]["deliveryOwnsSubmission"]
  >;
  /** The saved chats and tasks that own sessions and worktrees. */
  savedSessions: Pick<
    NodeTaskAssetServices,
    | "workspaceSessionStore"
    | "taskOwnership"
    | "runtimeHandoffs"
    | "sideChats"
    | "taskStore"
    | "agentSessionTurnStore"
  >;
  claudeSessionMetadata: ClaudeSessionMetadataPort;
  sessionMcp: Pick<SessionMcpService, "resolveStrict" | "resolveLenient">;
}) => {
  const { workspaceSessionStore: store, taskOwnership } = savedSessions;
  const readSessionRootRefs: typeof readSavedRoots = (scope) =>
    Effect.gen(function* () {
      const saved = yield* readSavedRoots(scope);
      const started = yield* live.readStartedRoots(scope);
      const keys = new Set(saved.map((root) => agentSessionRefKey(root)));
      return [...saved, ...started.filter((root) => !keys.has(agentSessionRefKey(root)))];
    });
  const baseTaskService = createTaskServiceWithMutationProgress({
    ...taskServiceInput,
    taskMergeGit: mergeGit,
    taskBranchClaims,
    reconcileForReset: (target) => taskPlacement.reconcileForReset(target),
    worktreeOwners: createTaskWorktreeOwnerReader({
      store,
      taskOwnership,
      checkoutSettings,
      ownerPaths: taskServiceInput.taskCleanup,
      claudeSessionMetadata,
    }),
    publishCompletion: (observation) =>
      selectedRunnerId.pipe(
        Effect.flatMap((id) =>
          live.publishOperation({
            type: "task_completion_updated",
            observation: { ...observation, runnerId: id },
          }),
        ),
      ),
    taskActivityGuard: createRuntimeTaskActivityGuard({
      withOwnerCleanup: (refs, work) => subagents().withOwnerCleanup(refs, work),
      runtimeRegistry: taskServiceInput.runtimeRegistry,
      hasUnresolvedTaskHandoff: (ref) =>
        agentSessionCommandService.handoff?.hasUnresolvedTaskHandoff(ref) === true,
      sessionService: live,
      readSessionRootRefs,
    }),
  });
  // The task sync loop runs the scheduled merge detection passes.
  const mergeDetection = createTaskMergeDetectionService({
    syncTargets: taskServiceInput.syncTargets,
    taskStore: taskServiceInput.taskStore,
    mergeGit,
    remoteFetch,
    workspaceSettingsService: taskServiceInput.workspaceSettingsService,
    publish: (snapshot) =>
      eventBus?.publish({ channel: "openducktor://task-merge-status-updated", payload: snapshot }),
    logger: eventServiceInput.lifecycleLogger,
  });
  const eventServices = createNodeTaskEventServices({
    ...eventServiceInput,
    settingsConfig: taskServiceInput.settingsConfig,
    baseTaskService,
    mergeDetection,
  });
  const completionWorkers = createHostOperationWorkers();
  const taskService = {
    ...eventServices.taskService,
    directMerge: (input: Parameters<typeof eventServices.taskService.directMerge>[0]) =>
      completionWorkers.run(eventServices.taskService.directMerge(input)),
    completeDirectMerge: (
      input: Parameters<typeof eventServices.taskService.completeDirectMerge>[0],
    ) => completionWorkers.run(eventServices.taskService.completeDirectMerge(input)),
    closeTask: (input: Parameters<typeof eventServices.taskService.closeTask>[0]) =>
      completionWorkers.run(eventServices.taskService.closeTask(input)),
    removeTaskWorktree: (
      input: Parameters<typeof eventServices.taskService.removeTaskWorktree>[0],
    ) => completionWorkers.run(eventServices.taskService.removeTaskWorktree(input)),
    linkMergedPullRequest: (
      input: Parameters<typeof eventServices.taskService.linkMergedPullRequest>[0],
    ) => completionWorkers.run(eventServices.taskService.linkMergedPullRequest(input)),
  };
  const taskPlacement = createTaskPlacement({
    ...placement,
    store: taskServiceInput.taskStore,
    sync: eventServices.taskSyncService,
  });
  const taskSessionStart = createTaskSessionStartPreparationService({
    placement: taskPlacement,
    ...taskServiceInput,
    naming,
  });
  const readHandoffPrefix: Parameters<typeof composeRuntimeHandoff>[0]["readPrefix"] = (
    input,
    candidate,
  ) =>
    Effect.gen(function* () {
      const pending = agentSessionCommandService.sideChats?.pendingPrefix(input, candidate);
      if (pending) return pending;
      return yield* savedSessions.runtimeHandoffs
        .prefix({ ...input, candidate })
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.read-prefix")));
    });
  const agentRuntimeQueryInput: Parameters<typeof createAgentRuntimeQueryService>[0] = {
    reads: workflowLaunch.queryReads,
    sessionTurns: savedSessions.agentSessionTurnStore,
    settingsConfig: taskServiceInput.settingsConfig,
    taskReader: taskServiceInput.taskStore,
    isAcceptedHandoffMember: (ref, scope): boolean =>
      agentSessionCommandService.handoff?.acceptedDestination(ref, scope) != null,
    isStagedHandoffMember: (ref): boolean =>
      agentSessionCommandService.handoff?.isStagedHandoffMember(ref) === true,
    projectHandoffHistory: (input, history) => {
      const staged = agentSessionCommandService.handoff?.acceptedDestination(input, undefined);
      return projectSavedHandoffHistory(
        history,
        (candidate) =>
          !candidate && staged?.receipt
            ? Effect.succeed({ firstMessageId: staged.firstMessageId, receipt: staged.receipt })
            : readHandoffPrefix(input, candidate),
        digestHandoffPrefix,
      ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.read-prefix")));
    },
  };
  const agentRuntimeQueries = createAgentRuntimeQueryService(agentRuntimeQueryInput);
  const historyInput = createRuntimeHistoryInput({
    settingsConfig: taskServiceInput.settingsConfig,
    readWorkflowRolePolicy,
  });
  const readVerificationHistory = (target: AgentMessageTarget, runtimeProfileId?: string) =>
    historyInput({ ...target, runtimeProfileId }).pipe(
      Effect.flatMap(agentRuntimeQueries.loadVerificationHistory),
      Effect.mapError((cause) => toHostOperationError(cause, "session.verifyHistory")),
    );
  const readSessionMessage = (target: AgentMessageTarget, messageId: string) =>
    historyInput(target).pipe(
      Effect.flatMap((input) => agentRuntimeQueries.loadSessionMessage(input, messageId)),
      Effect.mapError((cause) => toHostOperationError(cause, "session.readMessage")),
    );
  const turnPreparation = createSessionTurnPreparation({
    supportsSubagents: workflowLaunch.supportsSubagents,
    settings: taskServiceInput.workspaceSettingsService,
    settingsConfig: taskServiceInput.settingsConfig,
    queries: agentRuntimeQueries,
    taskReader: taskServiceInput.taskStore,
    taskWorkflows: taskServiceInput.taskWorkflows,
  });
  const goalRules = createSessionGoalRules({
    definitions: taskServiceInput.runtimeDefinitionsService,
    registry: taskServiceInput.runtimeRegistry,
  });
  const commandDeps: Omit<
    Parameters<typeof createAgentSessionCommandService>[0],
    "tasks" | "runtime"
  > = {
    repositoryPolicy,
    pauseForStop,
    deliveryOwnsSubmission,
    onInputIssued: (ref, kind) => subagents().onInputIssued(ref, kind),
    prepareSubagent: (ref) => subagents().prepareSubagent(ref),
    readSessionRootRefs,
    turnPreparation,
    goalRules,
    taskReader: taskServiceInput.taskStore,
    taskWorkflows: taskServiceInput.taskWorkflows,
    persistTaskModel: (input) =>
      eventServices.taskService.agentSessionUpdateModelDeferredPublication(input).pipe(
        Effect.mapError((cause) =>
          toHostOperationError(cause, "task-workflow-session.update-model"),
        ),
        Effect.map(({ updated, publish }) => ({
          updated,
          publish: publish.pipe(
            Effect.mapError((cause) =>
              toHostOperationError(cause, "task-workflow-session.publish-model"),
            ),
          ),
        })),
      ),
    taskLifecycle: taskServiceInput.taskSessionLifecycleCoordinator,
    taskSessionStart,
    prepareRolePolicy,
    sessionMcp,
    createHandoff: composeRuntimeHandoff({
      assets: savedSessions,
      subagents: {
        family: (ref) => subagents().family(ref),
        prepareHandoff: (...args) => subagents().prepareHandoff(...args),
        rebind: (chat, target) => subagents().rebind(chat, target),
      },
      sideChatServices: {
        store: savedSessions.sideChats,
        readVerificationHistory,
        turns: savedSessions.agentSessionTurnStore,
        settings: taskServiceInput.workspaceSettingsService,
        checkoutReads: taskServiceInput.checkoutReads,
        admissionGate: runtimeAdmission,
        sessionMcp,
        naming: { service: naming, settings: taskServiceInput.workspaceSettingsService },
        report: reportRenameFailure,
        runBackground: workflowLaunch.messageDelivery.runBackground,
        delivery: workflowLaunch.messageDelivery,
        sideChatFork: live.sideChatFork,
        newId: randomUUID,
        tryGuard: placement.tryGuard,
      },
      taskWorkflows: taskServiceInput.taskWorkflows,
      readWorkflowRolePolicy,
      prepareRolePolicy,
      settingsConfig: taskServiceInput.settingsConfig,
      runtimeStatus: taskServiceInput.runtimeRegistry.status,
      runtime: live,
      hasScheduledWork: (members) =>
        Effect.gen(function* () {
          if (members.some(subagents().hasWork)) return true;
          const queued = new Set(
            workflowLaunch.messageDelivery
              .listQueues(members[0]!)
              .filter((queue) => queue.entries.length)
              .map((queue) => agentSessionRefKey(queue.target)),
          );
          for (const member of members) {
            if (
              queued.has(agentSessionRefKey(member)) ||
              (yield* live.hasScheduledAutoResume(member))
            )
              return true;
          }
          return false;
        }),
      queries: agentRuntimeQueries,
      resolveParts: workflowLaunch.resolveParts,
      worktreeReads: taskServiceInput.taskSessionLifecycleCoordinator,
      readPrefix: readHandoffPrefix,
      taskPrompt: turnPreparation.context,
      publishWorkspace: publishUpdated,
      publishTask: (chat, agentSessions) => {
        const link = agentSessions
          .find(
            (record) =>
              record.role === chat.role &&
              record.runtimeKind === chat.first.runtimeKind &&
              record.workingDirectory === chat.first.workingDirectory &&
              record.externalSessionId === chat.first.externalSessionId,
          )
          ?.handoff?.links.at(-1);
        if (!link) return Effect.void;
        return live.publishTaskSessionRecords(
          { ...link.to, runnerId: link.runnerId, workspaceId: chat.workspaceId },
          { workspaceId: chat.workspaceId, taskId: chat.taskId, agentSessions },
        );
      },
    }),
  };
  const agentSessionCommandService: typeof live &
    ReturnType<typeof createAgentSessionCommandService> = {
    ...live,
    ...createAgentSessionCommandService({
      ...commandDeps,
      runtime: live,
      tasks: eventServices.taskService,
    }),
  };
  const taskSessions = createTaskSessionOperations({
    runtime: {
      ...live,
      ...agentSessionCommandService.prepareSessionCreation,
    },
    tasks: eventServices.taskService,
    taskReader: taskServiceInput.taskStore,
    taskWorkflows: taskServiceInput.taskWorkflows,
    prepareRolePolicy,
    sessionMcp,
    taskLifecycle: taskServiceInput.taskSessionLifecycleCoordinator,
    taskSessionStart,
    writes: {
      saveSession: eventServices.taskService.agentSessionUpsertDeferredPublication,
      applyStartEvent: eventServices.taskService.applyStartEventDeferredPublication,
    },
  });
  const forkWorkflowSession = createTaskWorkflowSessionFork({
    runtimeAdmission,
    resolveSessionProfileId: live.resolveSessionProfileId,
    commands: agentSessionCommandService,
    sessions: taskSessions,
    stop: live.stopSession,
  });
  const workflowLaunchService = createWorkflowLaunchService({
    supportsSubagents: workflowLaunch.supportsSubagents,
    messageDelivery: workflowLaunch.messageDelivery,
    readModelPreferences: workflowLaunch.readModelPreferences,
    resolveParts: workflowLaunch.resolveParts,
    queries: agentRuntimeQueries,
    settings: taskServiceInput.workspaceSettingsService,
    settingsConfig: taskServiceInput.settingsConfig,
    tasks: eventServices.taskService,
    taskReader: taskServiceInput.taskStore,
    taskWorkflows: taskServiceInput.taskWorkflows,
    worktrees: taskServiceInput.taskWorktreeService,
    git: taskServiceInput.gitPort,
    definitions: taskServiceInput.runtimeDefinitionsService,
    registry: taskServiceInput.runtimeRegistry,
    provider: createGitProviderService({
      resolver: taskServiceInput.gitProviderResolver,
      workspaceSettingsService: taskServiceInput.workspaceSettingsService,
    }),
    // The first instruction uses the same workflow send policy as a composer message.
    runtime: {
      ...live,
      sendUserMessage: agentSessionCommandService.sendUserMessage,
      updateSessionModel: agentSessionCommandService.updateSessionModel,
    },
    sessions: taskSessions,
    startPreparation: taskSessionStart,
  });
  return {
    ...eventServices,
    taskPlacement,
    readVerificationHistory,
    readSessionMessage,
    mergeDetection,
    taskService,
    shutdownCompletionOperations: completionWorkers.shutdown,
    agentSessionCommandService: { ...agentSessionCommandService, forkWorkflowSession },
    workflowLaunchService,
    workflowReads: createWorkflowReads(workspaceWorkflows),
    agentRuntimeQueries,
    turnPreparation,
    // The library reads running task sessions and publishes moved tasks. The library commands
    // and the `openducktor_workflows` bridge share it.
    workflowLibrary: createNodeWorkflowLibraryService({
      store: workflowLibraryStore,
      eventBus,
      live,
      readSessionRootRefs: readSavedRoots,
      settings: taskServiceInput.workspaceSettingsService,
      taskSync: eventServices.taskSyncService,
    }),
  };
};
