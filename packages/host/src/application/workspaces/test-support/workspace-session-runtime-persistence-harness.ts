import {
  mergeActionSettingsConfig,
  unconfiguredGitProviderResolver,
} from "../../../test-support/pull-request-sync-test-doubles";
import { workspaceLaunchModels } from "./workspace-launch-models";
import { passthroughSessionMcpService } from "../../../test-support/agent-asset-test-doubles";
import { createTestRunnerPorts } from "../../../test-support/test-runner-ports";
import { prepareNoRolePolicy } from "../../../test-support/workflow-role-policy";
import {
  allowAllGoalCommands,
  createAgentSessionRuntimeAdapterTestDouble,
  createClaudeSessionMetadataTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
  unexpectedEffectCall,
} from "../../../test-support/service-test-doubles";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { commandPreparationFixture } from "../../agent-sessions/test-support/command-preparation-fixture";
import { createWorkspaceSessionLaunchService } from "../workspace-session-launch-service";
import { resolveSessionMessageParts } from "../../attachments/resolve-session-message-parts";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import type {
  AcceptedAgentUserMessage,
  AgentSessionControlResumeInput,
  AgentSessionControlSendInput,
  AgentSessionControlUpdateModelInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionTranscriptEvent,
  HostRuntimeStatus,
  RuntimeKind,
  WorkspaceSession,
} from "@openducktor/contracts";
import { randomUUID } from "node:crypto";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import { assertAgentWorkStartCurrent } from "@openducktor/core";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { savedRepoSettingsReads } from "../../../test-support/repo-settings-test-doubles";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../../adapters/agent-sessions/live-session-adapter-registry";
import type { SqliteTaskStoreTestHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import {
  type HostError,
  HostOperationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type {
  AgentSessionRuntimeAdapterPort,
  AgentSessionTitleUpdateOutcome,
} from "../../../ports/agent-session-live-adapter-port";
import { createSessionFactConsumer } from "../../agent-sessions/session-fact-consumer";
import { createInProcessSessionFacts } from "../../agent-sessions/test-support/in-process-session-facts";
import { createMemoryAgentSessionTurnStore } from "../../../ports/agent-session-turn-store.test-support";
import { createAgentSessionCommandService } from "../../agent-sessions/agent-session-command-service";
import { createAgentSessionLiveStateService } from "../../agent-sessions/agent-session-live-state-service";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../../tasks/worktrees/task-session-lifecycle-coordinator";
import { createWorkspaceSessionOperationGate } from "../workspace-session-operation-gate";
import { createWorkspaceSessionRuntimePersistence } from "../workspace-session-runtime-persistence";
import {
  type WorkspaceSessionServiceDependencies,
  createWorkspaceSessionService,
} from "../workspace-session-service";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { workspaceCheckoutCatalog } from "./workspace-checkout-catalog";
import { createNamingTestDependencies } from "../../../test-support/naming-test-doubles";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";

type NativeTitleState = { nativeTitle: string | null };

export const waitFor = async (check: () => Promise<boolean> | boolean, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(1);
  }
  throw new Error("Timed out while waiting for the condition.");
};

export const createPersistenceHarness = async (
  database: SqliteTaskStoreTestHarness,
  runtimeKind: RuntimeKind = "opencode",
  draft = false,
  createControls?: (
    ref: AgentSessionLiveRef,
  ) => Partial<
    Pick<
      AgentSessionRuntimeAdapterPort,
      "sendUserMessage" | "updateSessionTitle" | "resumeSession" | "controlGoal"
    >
  >,
  roleSnapshot: WorkspaceSession["roleSnapshot"] = {
    id: "deleted-role",
    name: "Original role",
    systemPrompt: "Original instructions.",
  },
  runtimeProfileId: string = runtimeKind,
) => {
  const ref: AgentSessionLiveRef = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "fairnest",
    runtimeKind,
    externalSessionId: runtimeKind === "claude" ? randomUUID() : "native",
    workingDirectory: `${database.repoPath}/session-worktree`,
  };
  const storeRef = {
    workspaceId: "fairnest",
    sessionId: "session-1",
    ownershipScope: workspaceSessionOwnership({ workspaceId: "fairnest" }),
  };
  const catalog = workspaceCheckoutCatalog("fairnest", database.repoPath);
  const record: WorkspaceSession = {
    id: "session-1",
    runnerId: TEST_RUNNER_ID,
    runtimeKind,
    runtimeProfileId,
    externalSessionId: draft ? null : ref.externalSessionId,
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: ref.workingDirectory,
      branchName: "feature/session",
      worktreeState: "present",
    },
    roleSnapshot,
    selectedModel: {
      runtimeKind,
      runtimeProfileId,
      providerId: "provider",
      modelId: "stored-model",
      variant: "high",
    },
    generatedTitle: null,
    manualTitle: null,
    targetBranch: null,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  };
  const store = createSqliteWorkspaceSessionStore(database);
  await Effect.runPromise(store.create({ ...storeRef, session: record }));
  const updates: Array<{ workspaceId: string; session: WorkspaceSession }> = [];
  const events: AgentSessionLiveEnvelope[] = [];
  const starts: import("@openducktor/contracts").AgentSessionControlStartInput[] = [];
  let nativeAttached = true;
  let nativeModel = record.selectedModel ?? undefined;
  const inputs: Array<AgentSessionControlSendInput | AgentSessionControlResumeInput> = [];
  const releases: AgentSessionLiveRef[] = [];
  const stops: AgentSessionLiveRef[] = [];
  const activityTimes: number[] = [];
  const models: AgentSessionControlUpdateModelInput["model"][] = [];
  const titleAttempts: string[] = [];
  const titleState: NativeTitleState = { nativeTitle: null };
  const beforeBind: Effect.Effect<void, HostOperationError> = Effect.void;
  const beforeControl: Effect.Effect<void, HostError> = Effect.void;
  const beforeTitle: Effect.Effect<void, HostError> = Effect.void;
  const nativeStart: Effect.Effect<void, HostError> = Effect.void;
  const state = {
    ...titleState,
    // A version that has every runtime capability.
    runtimeVersion: "999.0.0",
    failSend: false,
    failSnapshot: false,
    failModel: false,
    failModelSave: false,
    failTargetSave: false,
    failRestore: false,
    failTitle: false,
    failTitleAfterWrite: false,
    failTitleWrite: false,
    titleNotAttached: false,
    failPublish: false,
    failActivity: false,
    firstTurnCompleted: true,
    publishAcceptedMessageDuringSend: false,
    registered: true,
    beforeResolveParts: Effect.void,
    nativeStart,
    beforeNativeWork: Effect.void,
    afterNativeWork: Effect.void,
    beforeSnapshot: Effect.void,
    beforeBind,
    beforeControl,
    beforeModelSave: Effect.void,
    beforeTitle,
    beforeTitleSave: Effect.void,
    onGateRequest: () => {},
    active: false,
  };
  const renameFailures: string[] = [];
  const failure = (message: string) =>
    Effect.fail(new HostOperationError({ operation: "test", message }));
  // Native Promise preparation can finish after its caller is interrupted.
  const nativeWork = <A>(
    input: Parameters<typeof assertAgentWorkStartCurrent>[0],
    work: Effect.Effect<A>,
  ) =>
    Effect.uninterruptible(
      state.beforeNativeWork.pipe(
        Effect.andThen(
          Effect.try({
            try: () => assertAgentWorkStartCurrent(input),
            catch: (cause) => toHostOperationError(cause, "test.native-work"),
          }),
        ),
        Effect.andThen(work),
        Effect.ensuring(state.afterNativeWork),
      ),
    );
  const accepted = (
    text = "First accepted prompt",
    timestamp = "2026-09-07T10:00:00Z",
  ): AcceptedAgentUserMessage => ({
    type: "user_message",
    externalSessionId: ref.externalSessionId,
    sessionRef: ref,
    timestamp,
    messageId: "user-1",
    message: text,
    parts: [{ kind: "text", text }],
    state: "read",
  });
  const baseGate = createWorkspaceSessionOperationGate();
  const operationGate: ReturnType<typeof createWorkspaceSessionOperationGate> = {
    ...baseGate,
    run: (ref, effect) =>
      Effect.sync(() => state.onGateRequest()).pipe(Effect.andThen(baseGate.run(ref, effect))),
  };
  const sessionTitleGate = createWorkspaceSessionOperationGate();
  let updateLiveRuntimeTitle:
    | ((title: string) => Effect.Effect<AgentSessionTitleUpdateOutcome, HostError>)
    | null = null;
  const naming = createNamingTestDependencies({
    settings: savedRepoSettingsReads(() => config),
  });
  const workspacePersistence = createWorkspaceSessionRuntimePersistence({
    sessionMcp: passthroughSessionMcpService(),
    naming,
    updateRuntimeSessionTitle: ({ title }) =>
      updateLiveRuntimeTitle
        ? updateLiveRuntimeTitle(title)
        : Effect.die(new Error("live title update is not wired")),
    operationGate,
    sessionTitleGate,
    store: {
      ...store,
      recordAcceptedMessage: (input) =>
        state.failActivity
          ? failure("activity write failed")
          : state.failTitleWrite && input.generatedTitle !== null
            ? failure("title write failed")
            : input.generatedTitle === null
              ? store.recordAcceptedMessage(input)
              : state.beforeTitleSave.pipe(Effect.andThen(store.recordAcceptedMessage(input))),
      setExecutionTarget: (input) =>
        state.failTargetSave ? failure("target save failed") : store.setExecutionTarget(input),
      setSelectedModel: (input) =>
        state.beforeModelSave.pipe(
          Effect.andThen(
            Effect.suspend(() =>
              state.failModelSave ? failure("model save failed") : store.setSelectedModel(input),
            ),
          ),
        ),
      recordActivity: (input) => {
        activityTimes.push(input.activity.occurredAt);
        return state.failActivity ? failure("activity write failed") : store.recordActivity(input);
      },
    },
    readOpenWorkspace: () => Effect.succeed(database.scope),
    settings: savedRepoSettingsReads(() => config),
    checkoutReads: createTestRunnerPorts({
      git: createGitPortTestDouble({
        canonicalizePath: (value) => Effect.succeed(value),
        isGitRepository: () => Effect.succeed(true),
        readCheckout: (path: string) =>
          Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
        isRegisteredWorktree: () => Effect.succeed(state.registered),
      }),
    }).checkoutReads,
    publishUpdated: (workspaceId, session) =>
      Effect.suspend(() =>
        state.failPublish
          ? failure("publication failed")
          : Effect.sync(() => {
              updates.push({ workspaceId, session });
            }),
      ),
    reportRenameFailure: (_runtimeRef, message) =>
      Effect.sync(() => {
        renameFailures.push(message);
      }),
  });
  const persistence = workspacePersistence;
  const sessionFacts = createSessionFactConsumer({
    workspace: workspacePersistence,
    readOpenWorkspace: () => Effect.succeed({ workspaceId: database.workspaceId }),
    turns: createMemoryAgentSessionTurnStore().store,
    tasks: database.store,
    publishActivityRecords: (scope, records) =>
      Effect.sync(() => {
        events.push({ type: "task_session_records_updated", ...scope, ...records });
      }),
    reportPersistenceFault: (ref, message) => live.reportPersistenceFault(ref, message),
    log: () => Effect.void,
  });
  const live = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
    persistence: createInProcessSessionFacts(sessionFacts),
    faultLog: () => Effect.void,
    publish: (event) => {
      events.push(event);
    },
  });
  updateLiveRuntimeTitle = (title) => live.updateSessionTitle({ ...ref, title });
  const registration = live.createRuntimeRegistration({
    runtimeId: "runtime",
    runtimeKind,
    runtimeProfileId,
  });
  await Effect.runPromise(
    live.registerRuntimeAdapter(
      createAgentSessionRuntimeAdapterTestDouble(registration, {
        listSnapshots: () => Effect.succeed([]),
        listRetainedSnapshots: () => Effect.succeed([]),
        readSnapshot: (ref) =>
          state.beforeSnapshot.pipe(
            Effect.andThen(
              state.failSnapshot
                ? failure("snapshot read failed")
                : Effect.succeed(
                    nativeAttached
                      ? {
                          type: "live" as const,
                          session: {
                            ref,
                            title: "Stored chat",
                            startedAt: "2026-09-07T10:00:00Z",
                            activity: "idle" as const,
                            pendingApprovals: [],
                            pendingQuestions: [],
                            contextUsage: null,
                          },
                        }
                      : { type: "missing" as const, ref },
                  ),
            ),
          ),
        releaseSession: (input) =>
          Effect.sync(() => {
            nativeAttached = false;
            releases.push(input);
            return true;
          }),
        stopSession: (input) =>
          Effect.sync(() => {
            nativeAttached = false;
            stops.push(input);
          }),
        startSession: (input) =>
          nativeWork(
            input,
            Effect.sync(() => {
              nativeAttached = true;
              starts.push(input);
              return {
                runnerId: input.runnerId,
                runtimeKind,
                externalSessionId: ref.externalSessionId,
                workingDirectory: ref.workingDirectory,
                startedAt: "2026-09-07T10:00:00Z",
                status: "idle" as const,
              };
            }),
          ).pipe(Effect.flatMap((summary) => state.nativeStart.pipe(Effect.as(summary)))),
        resumeSession: (input) =>
          state.beforeControl.pipe(
            Effect.andThen(
              nativeWork(
                input,
                Effect.sync(() => {
                  inputs.push(input);
                  nativeAttached = true;
                  return {
                    runnerId: input.runnerId,
                    externalSessionId: input.externalSessionId,
                    runtimeKind: input.runtimeKind,
                    workingDirectory: input.workingDirectory,
                    startedAt: "2026-09-07T10:00:00Z",
                    status: "idle" as const,
                    firstTurnCompleted: state.firstTurnCompleted,
                  };
                }),
              ),
            ),
          ),
        sendUserMessage: (input) =>
          state.beforeControl.pipe(
            Effect.andThen(
              Effect.suspend(() => {
                inputs.push(input);
                if (state.failSend) return failure("runtime rejected message");
                const acceptedMessage = { ...accepted(), model: nativeModel };
                if (!state.publishAcceptedMessageDuringSend) return Effect.succeed(acceptedMessage);
                return registration
                  .runMutation(
                    Effect.succeed({
                      value: undefined,
                      changes: [
                        {
                          type: "transcript_event" as const,
                          event: { ...acceptedMessage, sessionRef: ref },
                        },
                      ],
                    }),
                  )
                  .pipe(Effect.as(acceptedMessage));
              }),
            ),
          ),
        updateSessionModel: (input) =>
          Effect.suspend(() => {
            models.push(input.model);
            if (state.failModel) return failure("runtime rejected model");
            if (state.failRestore && models.length === 2) return failure("runtime restore failed");
            nativeModel = input.model ? { ...input.model, runtimeKind } : undefined;
            return Effect.void;
          }),
        updateSessionTitle: (input) =>
          state.beforeTitle.pipe(
            Effect.andThen(
              Effect.suspend((): Effect.Effect<AgentSessionTitleUpdateOutcome, HostError> => {
                titleAttempts.push(input.title);
                if (state.failTitle) return failure("runtime title update failed");
                if (state.titleNotAttached) return Effect.succeed({ status: "not_attached" });
                state.nativeTitle = input.title;
                if (state.failTitleAfterWrite) return failure("rollout was empty after name write");
                return Effect.succeed({ status: "renamed" });
              }),
            ),
          ),
        ...createControls?.(ref),
      }),
    ),
  );
  events.length = 0;
  const commands = createAgentSessionCommandService({
    sessionMcp: passthroughSessionMcpService(),
    taskWorkflows: builtinTaskWorkflows,
    prepareRolePolicy: prepareNoRolePolicy,
    goalRules: allowAllGoalCommands,
    turnPreparation: commandPreparationFixture,
    readSessionRootRefs: () =>
      Effect.succeed([
        {
          ...ref,
          sessionScope: { kind: "repository" as const, workspaceId: storeRef.workspaceId },
        },
      ]),
    pauseForStop: () => Effect.void,
    runtime: live,
    repositoryPolicy: persistence,
    taskReader: { getTask: () => Effect.die(new Error("unexpected task read")) },
    tasks: {
      agentSessionsList: () => Effect.die(new Error("unexpected task session read")),
      agentSessionUpsert: () => Effect.die(new Error("unexpected task session write")),
      agentSessionUpdateModel: () => Effect.die(new Error("unexpected task model write")),
      applyStartEvent: () => Effect.die(new Error("unexpected task transition")),
    },
    taskLifecycle: { acquireLifecycle: () => Effect.die(new Error("unexpected task lifecycle")) },
    taskSessionStart: {
      prepare: () => Effect.die(new Error("unexpected task start")),
      complete: () => Effect.die(new Error("unexpected task completion")),
    },
    persistTaskModel: () => Effect.die(new Error("unexpected task model write")),
  });
  const emitEffect = (event: AgentSessionTranscriptEvent) =>
    registration.runMutation(
      Effect.succeed({ value: undefined, changes: [{ type: "transcript_event", event }] }),
    );
  const emit = (event: AgentSessionTranscriptEvent) => Effect.runPromise(emitEffect(event));
  // The command owner prepares ownership; the runtime owns accepted model settings.
  const send = (text: string) =>
    Effect.runPromise(
      commands
        .prepareUserMessage({
          ...ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          parts: [{ kind: "text", text }],
        })
        .pipe(
          Effect.flatMap((content) =>
            commands.sendUserMessage({ ...content, delivery: "new_turn" }),
          ),
        ),
    );
  const get = () => Effect.runPromise(store.get(storeRef));
  const config = repoConfigFixture({
    workspaceId: "fairnest",
    workspaceName: "Fairnest",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: database.repoPath } }],
  });
  // The server gives the Workspace Session service the live port of the runner. Only resume and
  // fork go through the session commands.
  const workspaceLive = {
    ...live,
    resumeSession: commands.resumeSession,
    forkSession: commands.prepareSessionCreation.forkSession,
  };
  const workspaceDependencies = (): WorkspaceSessionServiceDependencies & {
    runnerId: string;
    runtime: Pick<RuntimeRegistryPort, "status">;
  } => {
    const machine = {
      git: createGitPortTestDouble({
        canonicalizePath: (value) => Effect.succeed(value),
        isGitRepository: () => Effect.succeed(true),
        readCheckout: (path: string) =>
          Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
        isRegisteredWorktree: () => Effect.succeed(state.registered),
      }),
      filesystem: createFilesystemPortTestDouble({}),
      worktreeFiles: createWorktreeFilePortTestDouble({}),
    };
    const runner = createTestRunnerPorts(machine);
    return {
      ...machine,
      ...workspaceLaunchModels(),
      gitProviderResolver: unconfiguredGitProviderResolver,
      settingsConfig: mergeActionSettingsConfig(),
      hasQueuedMessages: () => false,
      checkoutReads: runner.checkoutReads,
      worktreeStart: runner.worktreeStart,
      sessionWorktrees: runner.sessionWorktrees,
      ownerPaths: runner.taskCleanup,
      runnerId: TEST_RUNNER_ID,
      sessionMcp: passthroughSessionMcpService(),
      taskOwnership: database.taskOwnership,
      checkoutSettings: { readConfig: unexpectedEffectCall("checkout settings", "readConfig") },
      claudeSessionMetadata: createClaudeSessionMetadataTestDouble(),
      runtimeAdmission: { admit: (_kind, work) => work },
      runForkSourceOperation: commands.runForkSourceOperation,
      browserTabs: { closeOwnerTabs: () => Effect.succeed(false) },
      terminalService: {
        acquireWorkspaceSessionCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
      },
      lifecycle: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
      operationGate,
      hasUnresolvedHandoff: () => false,
      sessionTitleGate,
      isTitleSyncPending: persistence.isTitleSyncPending,
      markTitleSyncPending: persistence.markTitleSyncPending,
      store: {
        ...store,
        bindRuntimeSession: (input) =>
          state.beforeBind.pipe(Effect.andThen(store.bindRuntimeSession(input))),
      },
      settings: {
        ...savedRepoSettingsReads(config),
        getWorkspaceCatalog: () => Effect.succeed(catalog),
        listCustomAgentRoles: () => Effect.succeed([]),
      },
      runtime: {
        requireReady: () =>
          Effect.succeed({
            runtimeId: "runtime",
            kind: runtimeKind,
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
            runtimeRoute: { type: "local_http", endpoint: "http://localhost:1234" },
            startedAt: "2026-09-07T10:00:00Z",
          }),
        status: () => Effect.succeed(runtimeStatusFixture(runtimeKind, state.runtimeVersion)),
      },
      live: workspaceLive,
    };
  };
  return {
    operationGate,
    sessionTitleGate,
    workspaceLive,
    naming,
    config,
    catalog,
    ref,
    storeRef,
    record,
    store,
    live: { ...live, ...commands },
    persistence,
    updates,
    events,
    inputs,
    activityTimes,
    models,
    titleAttempts,
    renameFailures,
    state,
    accepted,
    emitEffect,
    emit,
    send,
    get,
    starts,
    releases,
    stops,
    workspaceService: () => createWorkspaceSessionService(workspaceDependencies()),
    launchService: (models = workspaceLaunchModels()) =>
      createWorkspaceSessionLaunchService({
        ...workspaceDependencies(),
        ...models,
        chatNaming: {
          registerCreated: persistence.registerCreated,
        },
        naming: naming.service,
        live,
        commands,
        resolveParts: (parts) =>
          state.beforeResolveParts.pipe(
            Effect.andThen(
              resolveSessionMessageParts(parts, {
                resolve: ({ path }) => Effect.succeed({ path }),
              }),
            ),
          ),
        publishUpdated: (workspaceId, session) =>
          Effect.sync(() => {
            updates.push({ workspaceId, session });
          }),
      }),
  };
};

const runtimeStatusFixture = (kind: RuntimeKind, version: string): HostRuntimeStatus => ({
  kind,
  enabled: true,
  configuredExecutablePath: kind,
  effectiveExecutablePath: kind,
  version,
  state: "ready",
  trigger: null,
  runtimeId: "runtime",
  startedAt: "2026-09-07T10:00:00Z",
  updatedAt: "2026-09-07T10:00:00Z",
  failure: null,
  revision: 1,
});
