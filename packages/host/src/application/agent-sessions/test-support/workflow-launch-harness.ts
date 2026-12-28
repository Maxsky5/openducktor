import { assignedTaskPlacement } from "../../../test-support/task-placement-test-double";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { inMemoryQueuePersistence } from "./in-memory-queue-persistence";
import { createTestRunnerPorts } from "../../../test-support/test-runner-ports";
import { blockSharedSettings } from "../../../test-support/repo-settings-test-doubles";
import { passthroughSessionMcpService } from "../../../test-support/agent-asset-test-doubles";
import { prepareNoRolePolicy } from "../../../test-support/workflow-role-policy";
import { BUILTIN_TASK_ASSIGNMENT } from "../../tasks/task-workflows";
import {
  allowAllGoalCommands,
  createAgentSessionRuntimeAdapterTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { disabledNamingService } from "../../../test-support/naming-test-doubles";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { promptSettingsOf } from "@openducktor/workflows";
import { mock } from "bun:test";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import { commandPreparationFixture } from "./command-preparation-fixture";
import { createAgentMessageDeliveryService } from "../agent-message-delivery-service";
import { createTaskSessionOperations } from "../task-session-operations";
import { createRuntimeRegistryPort } from "../../tasks/test-support/task-workflow-harness";
import { createTestRuntimeAdmissionGate } from "../../../test-support/runtime-admission-test-gate";
import {
  type AgentModelCatalog,
  type LoadAgentRuntimeCatalogInput,
  agentSessionRefKey,
  withModelAvailability,
} from "@openducktor/core";
import {
  type AgentSessionControlSendInput,
  type AgentSessionModelSelection,
  type AgentSessionRecord,
  type AgentSessionLiveSnapshot,
  type IssueType,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type WorkflowLaunchRequest,
  RUNTIME_DESCRIPTORS_BY_KIND,
  GITHUB_PROVIDER_DESCRIPTOR,
  repositoryGitProviderContextSchema,
  taskCardSchema,
  type SharedSettingName,
} from "@openducktor/contracts";
import type { RepositoryFilesPort } from "../../../ports/repository-files-port";
import {
  readRepoSettingsOf,
  type RepoSettingsRead,
} from "../../workspaces/shared-repo-settings-reads";
import { Deferred, Effect } from "effect";
import { collectTaskStatusChanges } from "../../../ports/task-status-changes";
import { createTaskStoreTestDouble } from "../../../test-support/task-store-test-double";
import { createTaskServiceWithMutationProgressTestDouble } from "../../../test-support/task-service-test-double";
import { createEventPublishingTaskService } from "../../tasks/event-publishing-task-service";
import { createTaskSessionStartPreparationService } from "../../tasks/worktrees/task-session-start-preparation-service";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../../tasks/worktrees/task-session-lifecycle-coordinator";
import { createAgentSessionCommandService } from "../agent-session-command-service";
import { createAgentSessionLiveStateService } from "../agent-session-live-state-service";
import { createLiveSessionAdapterRegistry } from "../../../adapters/agent-sessions/live-session-adapter-registry";
import { createWorkflowLaunchService } from "../workflow-launch-service";
import type { AutomaticWorkflowLaunchRequest } from "../workflow-launch-types";

/** An automatic request whose start check the harness adds. */
export type AutomaticLaunchInput = Omit<AutomaticWorkflowLaunchRequest, "policy"> & {
  policy: Omit<AutomaticWorkflowLaunchRequest["policy"], "startCheck">;
};
import type {
  AgentSessionControlGoalInput,
  AgentSessionSendOptions,
} from "../../../ports/agent-session-live-adapter-port";
import {
  AgentSessionMessageAcceptedError,
  AgentSessionMessageRejectedError,
  AgentSessionBusyError,
} from "../../../ports/agent-session-send-error";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { taskCardFixture } from "../../../test-support/task-card-fixture";
import { toSettingsSnapshot } from "../../workspaces/workspace-settings-model";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";
import { serviceOnTestRunner } from "../../../test-support/test-runner";

const unexpected = (operation: string) => () =>
  Effect.die(new Error(`Unexpected ${operation} in the workflow launch harness.`));

export const createLaunchHarness = async (
  runtimeKind: RuntimeKind = "codex",
  gates: {
    /** The runtime profile ID to register in the harness (defaults to the runtime kind). */
    runtimeProfileId?: string;
    modelPreferences?: Pick<RuntimeProfileSettings, "name" | "disabledModels">;
    /** The version that the registry reads from the runtime executable. */
    runtimeVersion?: string | null;
    holdRelease?: Effect.Effect<void>;
    /** Pauses before the worktree preparation starts. */
    beforePrepare?: Effect.Effect<void>;
    beforeMessageOperation?: Effect.Effect<void>;
    beforeMessagePreparation?: Effect.Effect<void>;
    beforeSendContext?: Effect.Effect<void>;
    keepAttachedOnStop?: boolean;
    forkSourceRead?: Effect.Effect<void>;
    nativeStart?: Effect.Effect<void>;
    nativeFork?: Effect.Effect<void>;
    beforeModelUpdate?: Effect.Effect<void>;
    startingHold?: Effect.Effect<void>;
    completion?: Effect.Effect<void, HostOperationError>;
    taskWorkflows?: TaskWorkflowResolver;
    /** The first issue type and status of the task. Defaults suit the built-in workflow. */
    task?: { issueType: IssueType; status: string };
  } = {},
) => {
  const taskWorkflows = gates.taskWorkflows ?? builtinTaskWorkflows;
  const workflow = taskWorkflows.forTask(BUILTIN_TASK_ASSIGNMENT);
  let task = taskCardFixture(
    {
      artifactSummary: workflow.emptyArtifactSummary(),
      pendingRunnerId: null,
      runnerId: null,
      id: "task",
      title: "Task",
      description: "Task context",
      status: gates.task?.status ?? "ready_for_dev",
      issueType: gates.task?.issueType ?? "task",
      priority: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    workflow,
  );
  let config = repoConfigFixture({
    workspaceId: "workspace",
    workspaceName: "Workspace",
    defaultModel: modelFor(runtimeKind),
    checkouts: [
      { runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo", worktreeBasePath: "/worktrees" } },
    ],
  });
  const settings = createDefaultGlobalConfig();
  const readGlobalConfig = mock(() => Effect.succeed(settings));
  const getSettingsSnapshot = mock(() => Effect.succeed(toSettingsSnapshot(settings)));
  let provider: import("@openducktor/contracts").RepositoryGitProviderContext = null;
  let providerFailure = false;
  const sendEntered = await Effect.runPromise(Deferred.make<void>());
  const records: AgentSessionRecord[] = [];
  const live = new Map<string, AgentSessionLiveSnapshot>();
  const starts: string[] = [],
    forks: string[] = [],
    resumes: string[] = [],
    stops: string[] = [];
  const sends: AgentSessionControlSendInput[] = [];
  const sendOptions: Array<AgentSessionSendOptions | undefined> = [];
  const goalCommands: AgentSessionControlGoalInput[] = [];
  const publications: string[] = [];
  const appliedEvents: string[] = [];
  const removedWorktrees: string[] = [];
  const deletedBranches: string[] = [];
  const envelopes: unknown[] = [];
  let catalogLoads = 0;
  let catalogSpeedAvailability: import("@openducktor/contracts").AgentSpeedAvailability | undefined;
  let modelSpeedLevels: import("@openducktor/contracts").AgentSpeedLevel[] = [
    { id: "fast", label: "Fast" },
  ];
  let sendFailure: "rejected" | "uncertain" | "accepted" | null = null;
  let publishFailure = false;
  let saveFailure = false;
  let worktreeExists = true;
  let sendGate: Effect.Effect<void> = Effect.void;
  // The native fake asks a blocking question after each accepted message.
  let questionAfterSend = true;
  let storeGate: Effect.Effect<void> = Effect.void;
  let publicationGate: Effect.Effect<void> = Effect.void;
  const liveSnapshot = (
    { runnerId, workspaceId }: { runnerId: string; workspaceId: string },
    workingDirectory: string,
    externalSessionId: string,
    title: string,
  ): AgentSessionLiveSnapshot => ({
    ref: { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId },
    activity: "idle",
    title,
    startedAt: timestamp,
    pendingApprovals: [],
    pendingQuestions: [],
    contextUsage: null,
  });
  const adapterProfileId = gates.runtimeProfileId ?? runtimeKind;
  const adapter = createAgentSessionRuntimeAdapterTestDouble(
    { runtimeId: "runtime", runtimeKind, runtimeProfileId: adapterProfileId },
    {
      listSnapshots: () => Effect.succeed([...live.values()]),
      readSnapshot: (ref) =>
        Effect.succeed(
          live.has(agentSessionRefKey(ref))
            ? { type: "live", session: live.get(agentSessionRefKey(ref))! }
            : { type: "missing", ref },
        ),
      startSession: (input) =>
        Effect.sync(() => {
          const externalSessionId = `session-${starts.length + 1}`;
          starts.push(externalSessionId);
          const session = liveSnapshot(input, input.workingDirectory, externalSessionId, "Native");
          live.set(agentSessionRefKey(session.ref), session);
          return {
            runnerId: input.runnerId,
            externalSessionId,
            runtimeKind,
            workingDirectory: input.workingDirectory,
            startedAt: timestamp,
            status: "idle" as const,
          };
        }).pipe(
          Effect.flatMap((summary) => (gates.nativeStart ?? Effect.void).pipe(Effect.as(summary))),
        ),
      forkSession: (input) =>
        Effect.sync(() => {
          const externalSessionId = `fork-${forks.length + 1}`;
          forks.push(input.parentExternalSessionId);
          const session = liveSnapshot(input, input.workingDirectory, externalSessionId, "Child");
          live.set(agentSessionRefKey(session.ref), session);
          return {
            runnerId: input.runnerId,
            externalSessionId,
            runtimeKind,
            workingDirectory: input.workingDirectory,
            startedAt: timestamp,
            status: "idle" as const,
          };
        }).pipe(
          Effect.flatMap((summary) => (gates.nativeFork ?? Effect.void).pipe(Effect.as(summary))),
        ),
      resumeSession: (input) =>
        Effect.sync(() => {
          resumes.push(input.externalSessionId);
          const session = liveSnapshot(
            input,
            input.workingDirectory,
            input.externalSessionId,
            "Resumed",
          );
          live.set(agentSessionRefKey(session.ref), session);
          return {
            runnerId: input.runnerId,
            externalSessionId: input.externalSessionId,
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            startedAt: timestamp,
            status: "idle" as const,
          };
        }),
      updateSessionModel: (input) =>
        Effect.gen(function* () {
          yield* gates.beforeModelUpdate ?? Effect.void;
          input.workStartGuard?.assertCurrent();
          input.onWorkIssued?.();
          const session = live.get(agentSessionRefKey(input));
          if (session)
            live.set(agentSessionRefKey(input), {
              ...session,
              model: input.model ? { ...input.model, runtimeKind } : undefined,
            });
          input.onWorkAccepted?.();
        }),
      controlGoal: (input, options) =>
        Effect.sync(() => {
          goalCommands.push(input);
          options?.onSent?.();
          return { type: "command_accepted" as const, commandName: "goal" };
        }),
      sendUserMessage: (input, options) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => options?.assertCurrent?.(),
            catch: (cause) =>
              cause instanceof HostValidationError ? cause : failure(String(cause)),
          });
          sends.push(input);
          sendOptions.push(options);
          if (live.get(agentSessionRefKey(input))?.activity === "running")
            return yield* new AgentSessionBusyError({
              message: "The session is still working.",
              cause: new Error("Native turn is active"),
            });
          options?.onSent?.();
          yield* Deferred.succeed(sendEntered, undefined);
          yield* sendGate;
          const accepted = {
            type: "user_message" as const,
            externalSessionId: input.externalSessionId,
            messageId: `message-${sends.length}`,
            message: "Native admitted",
            parts: [{ kind: "text" as const, text: "Native admitted" }],
            timestamp,
            state: "read" as const,
          };
          if (sendFailure === "rejected")
            return yield* new AgentSessionMessageRejectedError({
              operation: "native",
              message: "The model is not available.",
            });
          if (sendFailure === "uncertain") return yield* failure("Native connection lost");
          const current = live.get(agentSessionRefKey(input));
          if (current && questionAfterSend)
            live.set(agentSessionRefKey(input), {
              ...current,
              activity: "waiting_for_question",
              pendingQuestions: [{ requestId: "question", questions: [] }],
            });
          if (sendFailure === "accepted")
            return yield* new AgentSessionMessageAcceptedError(
              { sessionRef: input, acceptedMessage: accepted, stage: "live_update" },
              failure("Exact publication failure"),
            );
          return accepted;
        }),
      stopSession: (ref) =>
        Effect.sync(() => {
          stops.push(ref.externalSessionId);
          const session = live.get(agentSessionRefKey(ref));
          if (session && gates.keepAttachedOnStop) {
            session.activity = "idle";
            session.pendingQuestions = [];
          } else live.delete(agentSessionRefKey(ref));
        }),
      releaseSession: () => Effect.void,
    },
  );
  const runtimeAdmission = createTestRuntimeAdmissionGate();
  runtimeAdmission.open(adapterProfileId);
  const background: Effect.Effect<void, import("../../../effect/host-errors").HostError>[] = [];
  const messageDelivery = createAgentMessageDeliveryService({
    persistence: inMemoryQueuePersistence(),
    submissionFingerprint: JSON.stringify,
    prepare: (content) =>
      (gates.beforeMessagePreparation ?? Effect.void).pipe(
        Effect.andThen(commands.prepareUserMessage(content)),
      ),
    runOperation: (target, work, submissionId) =>
      (gates.beforeMessageOperation ?? Effect.void).pipe(
        Effect.andThen(commands.runMessageOperation(target, work, submissionId)),
      ),
    commitQueueResume: (commit) => commands.commitQueueResume(commit),
    prepareQueueResume: (content) => commands.prepareQueueResume(content),
    send: (input, options) => commands.sendUserMessage(input, options),
    steeringAvailability: () => Effect.succeed({ available: true }),
    publish: (event) => envelopes.push(event),
    runInBackground: (effect) => background.push(effect),
    now: () => timestamp,
  });
  const runtime = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed(gates.modelPreferences ?? { name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission,
    publish: (event) => envelopes.push(event),
    faultLog: () => Effect.void,
  });
  await Effect.runPromise(runtime.registerRuntimeAdapter(adapter));
  const taskReader = createTaskStoreTestDouble({
    getTask: (input) =>
      input.taskId === task.id
        ? Effect.succeed(task)
        : Effect.fail(new HostValidationError({ message: "Task not found" })),
  });
  const tasks = createEventPublishingTaskService({
    taskService: createTaskServiceWithMutationProgressTestDouble({
      agentSessionsList: () => Effect.succeed([...records]),
      agentSessionUpsert: (input) =>
        storeGate.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (saveFailure) return Effect.fail(failure("Ownership save failed"));
              const index = records.findIndex(
                (record) => record.externalSessionId === input.session.externalSessionId,
              );
              if (index >= 0) records[index] = input.session;
              else records.push(input.session);
              return Effect.succeed(true);
            }),
          ),
        ),
      agentSessionUpdateModel: (input) =>
        Effect.sync(() => {
          const index = records.findIndex(
            (record) => record.externalSessionId === input.identity.externalSessionId,
          );
          if (index < 0) return false;
          records[index] = { ...records[index]!, selectedModel: input.selectedModel };
          return true;
        }),
      applyStartEvent: (input) =>
        Effect.sync(() => {
          const decision = workflow.decide(input.eventId, task);
          if (decision.kind === "transition") task = { ...task, status: decision.to };
          return task;
        }),
      applyTaskEvent: (input) =>
        Effect.sync(() => {
          appliedEvents.push(input.eventId);
          const decision = workflow.decide(input.eventId, task);
          if (decision.kind === "transition") task = { ...task, status: decision.to };
          return { task, artifactChanges: [] };
        }),
      updateTask: (input) =>
        Effect.sync(() => {
          task = { ...task, ...taskCardSchema.parse({ ...task, ...input.patch }) };
          return task;
        }),
    }),
    taskSyncService: {
      runMutation: (_scope, mutation) => mutation,
      runCleanup: (_scope, cleanup) => cleanup,
      runStatusMutation: (_path, _operation, mutation, afterCommit) =>
        collectTaskStatusChanges(mutation).pipe(Effect.flatMap(afterCommit)),
      publishExternalTaskCreated: () => Effect.void,
      syncRepoPullRequests: () =>
        Effect.succeed({
          ran: false,
          changedTaskIds: [],
          reason: "not_configured",
          message: "Configure a Git provider.",
        }),
      publishTasksUpdated: (_repoPath, _changes, operation) =>
        publicationGate.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (publishFailure) return Effect.fail(failure("Ownership publication failed"));
              publications.push(operation);
              return Effect.succeed({
                epoch: "11111111-1111-4111-8111-111111111111",
                sequence: publications.length,
              });
            }),
          ),
        ),
    },
  });
  /** The reads of the trusted settings file of the checkout. */
  let settingsFileReads = 0;
  const repositoryFiles: RepositoryFilesPort = {
    openCheckout: (root) =>
      Effect.succeed({
        root,
        readFile: () =>
          Effect.sync(() => {
            settingsFileReads += 1;
            return { state: "file" as const, text: '{ "version": 1 }', revision: "settings" };
          }),
        listFiles: () => Effect.succeed([]),
        publishFile: () => Effect.die(new Error("unexpected shared file write")),
        removeFile: () => Effect.die(new Error("unexpected shared file removal")),
      }),
    revisionOf: (text) => text,
  };
  let brokenSettings: readonly SharedSettingName[] = [];
  const workspaceSettings = createWorkspaceSettingsServiceTestDouble({
    readRepoSettings: (workspace) => {
      const id = workspace instanceof Object ? workspace.workspaceId : workspace;
      if (id !== config.workspaceId)
        return Effect.fail(new HostValidationError({ message: "Unknown workspace" }));
      // The checkout is trusted, so each read reads its settings file.
      return readRepoSettingsOf(
        {
          files: repositoryFiles,
          checkouts: {
            readTrust: () => Effect.succeed({ repoPath: "/repo", commandsDigest: null }),
          },
        },
        config,
      ).pipe(
        Effect.map((read): RepoSettingsRead =>
          brokenSettings.length === 0 ? read : blockSharedSettings(read, [...brokenSettings]),
        ),
      );
    },
    getLocalRepoConfigByRepoPath: () => Effect.succeed(config),
    getSettingsSnapshot,
  });
  const git = createGitPortTestDouble({
    canonicalizePath: (path) => Effect.succeed(path),
    isGitRepository: () => Effect.succeed(true),
    isRegisteredWorktree: () => Effect.succeed(true),
    readCheckout: (path: string) => Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
    getCurrentBranch: () => Effect.succeed({ name: "odt/task-task", detached: false }),
    referenceExists: () => Effect.succeed(true),
    listRefNames: () => Effect.succeed([]),
    listRemoteNames: () => Effect.succeed([]),
    createWorktree: () =>
      Effect.sync(() => {
        worktreeExists = true;
      }),
    configureBranchUpstream: () => Effect.succeed(null),
    removeWorktree: (_repoPath, path) =>
      Effect.sync(() => {
        removedWorktrees.push(path);
        worktreeExists = false;
      }),
    deleteLocalBranch: (_repoPath, branch) =>
      Effect.sync(() => {
        deletedBranches.push(branch);
      }),
  });
  const settingsConfig = createSettingsConfigTestDouble({ readGlobalConfig });
  const filesystem = createFilesystemPortTestDouble({
    exists: (path) => Effect.sync(() => (path === "/worktrees/task" ? worktreeExists : true)),
    join: (...parts) => parts.join("/"),
  });
  const lifecycle = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  const descriptor = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind];
  const readyProfileIds: string[] = [];
  const catalogLoadInputs: LoadAgentRuntimeCatalogInput[] = [];
  const registry = createRuntimeRegistryPort({
    status: () =>
      Effect.succeed({
        kind: runtimeKind,
        enabled: true,
        configuredExecutablePath: runtimeKind,
        effectiveExecutablePath: runtimeKind,
        version: gates.runtimeVersion === undefined ? "9.9.9" : gates.runtimeVersion,
        state: "ready" as const,
        trigger: null,
        runtimeId: "runtime",
        startedAt: timestamp,
        updatedAt: timestamp,
        failure: null,
        revision: 1,
      }),
    requireReady: (profileId) =>
      Effect.sync(() => {
        readyProfileIds.push(profileId);
        return {
          runtimeId: "runtime",
          kind: runtimeKind,
          descriptor,
          startedAt: timestamp,
          runtimeRoute: { type: "local_http" as const, endpoint: "http://localhost:1234" },
        };
      }),
  });
  const { worktreeStart } = createTestRunnerPorts({
    git,
    filesystem,
    worktreeFiles: createWorktreeFilePortTestDouble({
      ensureDirectory: () => Effect.void,
      copyConfiguredPaths: () => Effect.void,
      resolveWorktreePath: (_repoPath, path) => path,
      pathIsWithinRoot: (root, path) => Effect.succeed(root === path),
      resolvePathWithinRoot: (_root, path) =>
        Effect.succeed({
          canonicalPath: path,
          cleanupPath: path,
          kind: "descendant",
          isSymlink: false,
        }),
      removePathIfPresent: () => Effect.void,
    }),
    paths: createMachinePathsTestDouble({
      join: (...parts) => parts.join("/"),
      defaultWorktreeBasePath: () => "/worktrees",
      resolveConfiguredPath: (path) => path,
    }),
  });
  const preparation = createTaskSessionStartPreparationService({
    placement: assignedTaskPlacement,
    naming: disabledNamingService,
    taskWorkflows,
    taskStore: taskReader,
    gitPort: git,
    settingsConfig,
    workspaceSettingsService: workspaceSettings,
    runtimeRegistry: registry,
    runtimeDefinitionsService: { listRuntimeDefinitions: () => [descriptor] },
    taskSessionLifecycleCoordinator: lifecycle,
    worktreeStart,
  });
  // The first instruction uses the same workflow send policy as a composer message.
  const commands = createAgentSessionCommandService({
    sessionMcp: passthroughSessionMcpService(),
    taskWorkflows,
    prepareRolePolicy: prepareNoRolePolicy,
    goalRules: allowAllGoalCommands,
    turnPreparation: {
      ...commandPreparationFixture,
      context: (target) =>
        Effect.gen(function* () {
          yield* gates.beforeSendContext ?? Effect.void;
          return workflow.prompts.systemPrompt({
            role: target.sessionScope.kind === "workflow" ? target.sessionScope.role : "build",
            task: {
              taskId: task.id,
              title: task.title,
              issueType: task.issueType,
              status: task.status,
              description: task.description,
            },
            settings: promptSettingsOf(settings, config),
          }).prompt;
        }),
    },
    readSessionRootRefs: (scope) =>
      tasks.agentSessionsList({ workspaceId: scope.workspaceId, taskId: "task" }).pipe(
        Effect.map((records) =>
          records.map((record) => ({
            workspaceId: scope.workspaceId,
            ...record,
            sessionScope: {
              kind: "workflow" as const,
              workspaceId: "workspace",
              taskId: "task",
              role: record.role,
            },
          })),
        ),
        Effect.mapError(
          (cause) =>
            new HostOperationError({ operation: "test.read-roots", message: cause.message }),
        ),
      ),
    runtime,
    tasks,
    taskReader,
    taskLifecycle: lifecycle,
    taskSessionStart: preparation,
    persistTaskModel: (input) =>
      tasks.agentSessionUpdateModel(input).pipe(
        Effect.map((updated) => ({ updated, publish: Effect.void })),
        Effect.mapError(
          (cause) =>
            new HostOperationError({ operation: "test.persist-model", message: cause.message }),
        ),
      ),
    pauseForStop: messageDelivery.pauseForStop,
    repositoryPolicy: {
      run: unexpected("repository operation"),
      runSend: unexpected("repository send"),
      prepareResume: unexpected("repository resume"),
      prepareForkSource: () => Effect.die(new Error("unexpected fork source read")),
      prepareSend: unexpected("repository send"),
      prepareDelivery: unexpected("repository send"),
      recordAcceptedMessage: unexpected("repository message record"),
      recordAcceptedGoal: unexpected("repository goal record"),
      prepareModelUpdate: unexpected("repository model update"),
      validateRef: unexpected("repository validation"),
    },
  });
  const service = serviceOnTestRunner(
    createWorkflowLaunchService({
      supportsSubagents: Effect.succeed(true),
      taskWorkflows,
      messageDelivery,
      resolveParts: (parts) => Effect.succeed(parts),
      settings: workspaceSettings,
      settingsConfig,
      startPreparation: preparation,
      tasks,
      taskReader,
      git,
      definitions: { listRuntimeDefinitions: () => [descriptor] },
      registry,
      readModelPreferences: (_, id) => Effect.succeed(gates.modelPreferences ?? { name: id }),
      queries: {
        loadRuntimeCatalog: (input) =>
          Effect.sync(() => {
            catalogLoads += 1;
            catalogLoadInputs.push(input);
            const catalog: AgentModelCatalog = {
              models: [
                {
                  id: "provider/model",
                  providerId: "provider",
                  providerName: "Provider",
                  modelId: "model",
                  modelName: "Model",
                  aliases: ["model-alias"],
                  variants: ["medium", "high"],
                  speedLevels: modelSpeedLevels,
                },
                {
                  id: "provider/other",
                  providerId: "provider",
                  providerName: "Provider",
                  modelId: "other",
                  modelName: "Other",
                  variants: [],
                },
              ],
              defaultModelsByProvider: {},
            };
            if (catalogSpeedAvailability) {
              catalog.speedAvailability = catalogSpeedAvailability;
            }
            return withModelAvailability(
              { models: { status: "available", catalog } },
              gates.modelPreferences?.disabledModels ?? [],
              gates.modelPreferences?.name,
            );
          }),
      },
      provider: {
        getContext: () =>
          providerFailure ? Effect.fail(failure("Provider read failed")) : Effect.succeed(provider),
      },
      worktrees: {
        getTaskWorktree: () =>
          Effect.succeed(worktreeExists ? { workingDirectory: "/worktrees/task" } : null),
      },
      runtime: {
        ...runtime,
        sendUserMessage: commands.sendUserMessage,
        updateSessionModel: commands.updateSessionModel,
        holdWorkflowLaunch: (ref, held) =>
          (held ? (gates.startingHold ?? Effect.void) : (gates.holdRelease ?? Effect.void)).pipe(
            Effect.andThen(runtime.holdWorkflowLaunch(ref, held)),
          ),
      },
      sessions: createTaskSessionOperations({
        sessionMcp: passthroughSessionMcpService(),
        taskWorkflows,
        prepareRolePolicy: prepareNoRolePolicy,
        runtime,
        tasks: {
          ...tasks,
          agentSessionsList: (input) =>
            (gates.forkSourceRead ?? Effect.void).pipe(
              Effect.andThen(tasks.agentSessionsList(input)),
            ),
        },
        taskReader,
        taskLifecycle: lifecycle,
        taskSessionStart: {
          ...preparation,
          prepare: (input) =>
            (gates.beforePrepare ?? Effect.void).pipe(Effect.andThen(preparation.prepare(input))),
        },
        writes: {
          saveSession: tasks.agentSessionUpsertDeferredPublication,
          applyStartEvent: (input) =>
            (gates.completion ?? Effect.void).pipe(
              Effect.andThen(tasks.applyStartEventDeferredPublication(input)),
            ),
        },
      }),
    }),
  );
  return {
    service,
    taskReader,
    /** Starts an automatic launch whose start check always passes. */
    launchAutomatic: (request: AutomaticLaunchInput) =>
      service.launch({
        ...request,
        policy: { ...request.policy, startCheck: Effect.succeed({ start: true as const }) },
      }),
    commands: serviceOnTestRunner(commands),
    messageDelivery,
    runBackground: async () => {
      while (background.length > 0) await Effect.runPromise(background.shift()!);
    },
    sendEntered,
    lifecycle,
    enablePullRequests: (enabled = true) => {
      provider = repositoryGitProviderContextSchema.parse({
        descriptor: GITHUB_PROVIDER_DESCRIPTOR,
        config: {
          id: "github",
          enabled,
          autoDetected: false,
          repository: { host: "github.com", owner: "example", name: "repo" },
        },
        health: enabled
          ? {
              providerId: "github",
              enabled: true,
              available: true,
              executablePath: "gh",
              version: "gh version 2.95",
              authenticated: true,
              account: "example",
              repositoryMappingValid: true,
            }
          : {
              providerId: "github",
              enabled: false,
              available: false,
              executablePath: null,
              version: null,
              authenticated: false,
              account: null,
              repositoryMappingValid: null,
              reason: "GitHub provider is not enabled for this repository.",
            },
      });
    },
    /** Adds a session that the task owns. A live session also gets a runtime snapshot. */
    addTaskSession: (
      externalSessionId: string,
      options: {
        role?: string;
        startedAt?: string;
        runtimeProfileId?: RuntimeProfileId;
        selectedModel?: AgentSessionModelSelection;
        live?: boolean;
        working?: boolean;
        pendingQuestion?: { blocking: boolean };
      } = {},
    ) => {
      const workingDirectory = "/worktrees/task";
      const record: (typeof records)[number] = {
        runnerId: TEST_RUNNER_ID,
        externalSessionId,
        runtimeKind,
        workingDirectory,
        role: options.role ?? "build",
        startedAt: options.startedAt ?? timestamp,
        selectedModel: options.selectedModel ?? modelFor(runtimeKind),
      };
      if (options.runtimeProfileId !== undefined) {
        record.runtimeProfileId = options.runtimeProfileId;
      }
      records.push(record);
      if (options.live) {
        const snapshot = liveSnapshot(
          { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" },
          workingDirectory,
          externalSessionId,
          "Existing",
        );
        if (options.working) snapshot.activity = "running";
        if (options.pendingQuestion)
          snapshot.pendingQuestions = [
            { requestId: "open-question", questions: [], ...options.pendingQuestion },
          ];
        live.set(agentSessionRefKey(snapshot.ref), snapshot);
      }
      return { externalSessionId, runtimeKind, workingDirectory };
    },
    runtime,
    records,
    runtimeAdmission,
    live,
    starts,
    forks,
    resumes,
    stops,
    sends,
    sendOptions,
    goalCommands,
    publications,
    appliedEvents,
    removedWorktrees,
    deletedBranches,
    envelopes,
    settings,
    settingsReads: { global: readGlobalConfig, snapshot: getSettingsSnapshot },
    config,
    catalogLoads: () => catalogLoads,
    catalogLoadInputs,
    readyProfileIds,
    getTask: () => task,
    setTaskType: (issueType: typeof task.issueType) => {
      task = { ...task, issueType };
    },
    setTaskStatus: (status: typeof task.status) => {
      task = { ...task, status };
    },
    setModelDefault: (value: typeof config.defaultModel) => {
      config = { ...config, defaultModel: value };
    },
    setCatalogSpeedAvailability: (value: typeof catalogSpeedAvailability) => {
      catalogSpeedAvailability = value;
    },
    setModelSpeedLevels: (value: typeof modelSpeedLevels) => {
      modelSpeedLevels = value;
    },
    setPromptOverrides: (value: typeof config.promptOverrides) => {
      config = { ...config, promptOverrides: value };
    },
    setPromptAppends: (value: typeof config.promptAppends) => {
      config = { ...config, promptAppends: value };
    },
    setSendFailure: (value: typeof sendFailure) => {
      sendFailure = value;
    },
    setPublishFailure: () => {
      publishFailure = true;
    },
    setProviderFailure: () => {
      providerFailure = true;
    },
    setSaveFailure: () => {
      saveFailure = true;
    },
    /** The reads of the shared settings file so far. */
    settingsFileReads: () => settingsFileReads,
    /** Blocks `names`, as a broken trusted file does. */
    breakSharedSettings: (names: readonly SharedSettingName[]) => {
      brokenSettings = names;
    },
    setRoleDefault: (role: string, value: NonNullable<typeof config.defaultModel>) => {
      config = { ...config, agentDefaults: { ...config.agentDefaults, [role]: value } };
    },
    setWorktreeExists: (value: boolean) => {
      worktreeExists = value;
    },
    setSendGate: (value: typeof sendGate) => {
      sendGate = value;
    },
    setQuestionAfterSend: (value: boolean) => {
      questionAfterSend = value;
    },
    setStoreGate: (value: typeof storeGate) => {
      storeGate = value;
    },
    setPublicationGate: (value: typeof publicationGate) => {
      publicationGate = value;
    },
  };
};

export const timestamp = "2026-10-03T12:00:00.000Z";
export const modelFor = (runtimeKind: RuntimeKind) => ({
  runtimeKind,
  providerId: "provider",
  modelId: "model",
  variant: "medium",
});
export const requestFor = (runtimeKind: RuntimeKind): WorkflowLaunchRequest => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace",
  taskId: "task",
  policy: {
    kind: "manual",
    actionId: "build_implementation_start",
    decision: { startMode: "fresh", selectedModel: modelFor(runtimeKind) },
  },
  instruction: { kind: "kickoff", text: "\n  first instruction\n" },
});
export const failure = (message: string) =>
  new HostOperationError({ operation: "native", message });
