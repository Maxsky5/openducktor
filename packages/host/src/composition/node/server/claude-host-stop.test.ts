import { createSessionFoldersTestDouble } from "../../../test-support/session-folders";
import { expect, spyOn, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND, type SessionLaunchResult } from "@openducktor/contracts";
import { createRuntimeAdmissionGate } from "@openducktor/runtime-orchestration";
import { Effect, Fiber } from "effect";
import {
  createClaudeAgentSdkEventHub,
  createClaudeLiveSessionAdapterPreparer,
} from "../../../adapters/agent-sessions/claude-live-session-adapter";
import { createClaudeServiceFixture } from "../../../adapters/claude/claude-agent-sdk-service.test-support";
import * as sessionFactory from "../../../adapters/claude/claude-agent-sdk-session-factory";
import {
  createClaudeSession,
  createNonAdmittingClaudeSession,
} from "../../../adapters/claude/claude-agent-sdk-session-io.test-support";
import { createClaudeAgentSdkSessionStore } from "../../../adapters/claude/claude-agent-sdk-session-store";
import { createSessionLaunchService } from "../../../application/agent-sessions/session-launch-service";
import { AgentSessionLiveRegistration } from "../../../ports/agent-session-live-adapter-port";
import { unexpectedAgentAssets } from "../../../test-support/agent-asset-test-doubles";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import { unexpectedTextGeneration } from "../../../test-support/text-generation-test-doubles";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";
import { createNodeHostRouterLifecycle } from "./node-host-router-lifecycle";

const runtimeId = "runtime-1";
const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo", runtimeKind: "claude" } as const;
const workflowScope = {
  kind: "workflow",
  workspaceId: "repo",
  taskId: "task-1",
  role: "build",
} as const;

const createAdapter = async () => {
  const hub = createClaudeAgentSdkEventHub();
  const store = createClaudeAgentSdkSessionStore({ emit: hub.emit });
  const service = createClaudeServiceFixture(null, hub.emit, store, {
    resolveMcpBridgeConnection: () =>
      Effect.succeed({
        workspaceId: "repo",
        hostUrl: "http://127.0.0.1:1",
        hostToken: "test-token",
      }),
  });
  const prepared = await Effect.runPromise(
    createClaudeLiveSessionAdapterPreparer({
      eventHub: hub,
      liveSessionLifecycle: {
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.map(mutation, ({ value }) => value),
          ),
      },
      service,
      sessionStore: store,
      runtimeServices: {
        textGeneration: unexpectedTextGeneration,
        agentAssets: unexpectedAgentAssets(),
      },
      workingDirectoryDependencies: {
        gitPort: createGitPortTestDouble({}),
        filesystem: { canonicalize: (path) => Effect.succeed(path) },
        worktreeBases: createTestWorktreeBases({
          defaultRepoWorktreeBasePath: () => "/legacy-worktrees/repo",
          defaultWorktreeBasePath: () => "/worktrees/repo",
          resolveConfiguredPath: (path) => path,
        }),
        sessionFolders: createSessionFoldersTestDouble(),
        workspaceSettingsService: {
          getLocalRepoConfig: () => Effect.succeed(repoConfigFixture()),
        },
      },
    })({
      kind: "claude",
      runtimeProfileId: "claude",
      runtimeId,
      runtimeRoute: { type: "host_service", identity: runtimeId },
      startedAt: "2026-07-17T10:00:00.000Z",
      descriptor: RUNTIME_DESCRIPTORS_BY_KIND.claude,
    }),
  );
  await Effect.runPromise(prepared.startForwarding());
  return { adapter: prepared.adapter, store };
};

/** The host lifecycle with the launches and the runtime of this test. All other parts do nothing. */
const createHost = (
  launches: { shutdown: () => Effect.Effect<void> },
  stopRuntimes: Effect.Effect<void, Error>,
) => {
  const nothing = () => Effect.void;
  const phase = (work: Effect.Effect<void, Error>) => () =>
    work.pipe(Effect.orDie, Effect.as({ failedSteps: [], loggingFailure: undefined }));
  return createNodeHostRouterLifecycle({
    assets: { taskStoreConnectionShutdownStep: { label: "store", run: nothing } },
    initializeAdmission: nothing,
    initializeMessageQueues: nothing,
    shutdownWorkspaceImports: nothing,
    shutdownWorkspaceSessionPersistence: nothing,
    drainSessionFacts: nothing,
    shutdownSubagents: nothing,
    shutdownSessionLaunches: launches.shutdown,
    shutdownMessageDeliveries: nothing,
    unsubscribeImportCatalogs: () => {},
    notifications: { initialize: nothing, dispose: nothing },
    sessionSnoozes: { initialize: nothing, dispose: nothing },
    autopilot: { initialize: nothing, dispose: nothing },
    azureDevOpsConnection: { shutdown: nothing },
    workspaceProviderSetup: { shutdown: nothing },
    runner: {
      start: nothing,
      quiesce: phase(Effect.void),
      stop: phase(stopRuntimes),
      close: phase(Effect.void),
    },
    lifecycleLogger: { info: nothing, error: nothing },
    startupSweep: nothing,
    taskAssetStagingService: { shutdownCleanup: nothing },
    taskSyncService: {
      startTaskSyncLoop: () => Effect.die(new Error("The test starts no task sync loop.")),
    },
    mergeDetection: { shutdown: nothing },
    runnerGitRefresh: { start: nothing, shutdown: nothing },
    branchAutoUpdates: { start: nothing, shutdown: nothing },
  });
};

test.each(["finishes", "fails", "begins later and finishes"] as const)(
  "stops the host when a start %s while Claude does not confirm a message of another session",
  async (outcome) => {
    const { adapter, store } = await createAdapter();
    const admission = createRuntimeAdmissionGate();
    admission.open("claude");
    const talking = createNonAdmittingClaudeSession({
      externalSessionId: "session-b",
      runtimeId,
      input: {
        ...scope,
        workingDirectory: "/repo",
        sessionScope: workflowScope,
        runtimePolicy: { kind: "claude" },
        systemPrompt: "",
      },
    });
    store.set(talking);
    const starting = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const create = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async ({ input, sessionInput, sessionStore }) => {
        starting.resolve();
        await finish.promise;
        if (outcome === "fails") throw new Error("Claude did not start");
        const session = createClaudeSession({
          externalSessionId: sessionInput.externalSessionId,
          runtimeId,
          input,
        });
        sessionStore.set(session);
        return { ...session.summary, externalSessionId: sessionInput.externalSessionId };
      },
    );
    // A workspace launch cannot be interrupted while it starts its session.
    const launches = createSessionLaunchService<string, SessionLaunchResult>({
      runtime: {
        holdWorkflowLaunch: () => Effect.void,
        stopSession: adapter.stopSession,
        reportLaunchFailure: () => Effect.succeed(null),
      },
      initial: () => Effect.succeed({ workspaceId: "repo", status: "completed" }),
      key: (key) => key,
      run: () =>
        Effect.uninterruptible(
          admission.admit(
            "claude",
            adapter.startSession({
              ...scope,
              workingDirectory: "/repo",
              sessionScope: workflowScope,
              systemPrompt: "Build",
            }),
          ),
        ),
    });
    try {
      const start = async () => {
        const launch = Effect.runFork(launches.launch("session-a"));
        await starting.promise;
        return launch;
      };
      const earlyLaunch = outcome === "begins later and finishes" ? null : await start();
      const sent = Promise.withResolvers<void>();
      const send = Effect.runFork(
        admission.admit(
          "claude",
          adapter.sendUserMessage(
            {
              ...scope,
              workingDirectory: "/repo",
              externalSessionId: "session-b",
              sessionScope: workflowScope,
              parts: [{ kind: "text", text: "Hello" }],
              delivery: "new_turn",
            },
            { onSent: () => sent.resolve() },
          ),
        ),
      );
      await sent.promise;
      const launch = earlyLaunch ?? (await start());

      const host = createHost(
        launches,
        admission
          .cancel("claude", "The host stops.")
          .pipe(Effect.andThen(adapter.releaseRuntime()), Effect.asVoid),
      );
      const stopped = Effect.runPromise(host.dispose());
      finish.resolve();
      await stopped;

      await Effect.runPromise(Fiber.await(launch));
      await Effect.runPromise(Fiber.await(send));
      expect([...store.values()]).toEqual([]);
      expect(talking.abortController.signal.aborted).toBe(true);
    } finally {
      create.mockRestore();
    }
  },
);
