import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import { allowAllGoalCommands } from "../../test-support/service-test-doubles";
import { createNamingTestDependencies } from "../../test-support/naming-test-doubles";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  builtinWorkflowRolePolicy,
  prepareNoRolePolicy,
} from "../../test-support/workflow-role-policy";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { commandPreparationFixture } from "../agent-sessions/test-support/command-preparation-fixture";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  AgentSessionControlUpdateTitleInput,
  AgentSessionLiveRef,
} from "@openducktor/contracts";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestOpenCodeLiveSessionAdapterPreparer as createOpenCodeLiveSessionAdapterPreparer } from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import {
  acceptedMessageText,
  createRuntimeHarness,
  ignoreObservationLoss,
} from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { type HostError } from "../../effect/host-errors";
import type { AgentSessionTitleUpdateOutcome } from "../../ports/agent-session-live-adapter-port";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { createAgentSessionCommandService } from "../agent-sessions/agent-session-command-service";
import { createAgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { createSessionFactConsumer } from "../agent-sessions/session-fact-consumer";
import { createInProcessSessionFacts } from "../agent-sessions/test-support/in-process-session-facts";
import { createMemoryAgentSessionTurnStore } from "../../ports/agent-session-turn-store.test-support";
import { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import { createWorkspaceSessionRuntimePersistence } from "./workspace-session-runtime-persistence";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

describe("Workspace Session runtime rename through the real OpenCode live adapter", () => {
  let database: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    database = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await database.cleanup();
  });

  test("completes the first send and renames the runtime session", async () => {
    const ref: AgentSessionLiveRef = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "fairnest",
      runtimeKind: "opencode",
      externalSessionId: "native",
      workingDirectory: `${database.repoPath}/session-worktree`,
    };
    const storeRef = {
      workspaceId: "fairnest",
      sessionId: "session-1",
      ownershipScope: workspaceSessionOwnership({ workspaceId: "fairnest" }),
    };
    const store = createSqliteWorkspaceSessionStore(database);
    await Effect.runPromise(
      store.create({
        ...storeRef,
        session: {
          id: "session-1",
          runnerId: TEST_RUNNER_ID,
          runtimeKind: "opencode",
          externalSessionId: "native",
          executionTarget: {
            kind: "local_worktree",
            workingDirectory: ref.workingDirectory,
            branchName: "feature/session",
            worktreeState: "present",
          },
          roleSnapshot: { id: "role", name: "Role", systemPrompt: "Instructions." },
          selectedModel: null,
          generatedTitle: null,
          manualTitle: null,
          targetBranch: null,
          createdAt: 0,
          updatedAt: 0,
          archivedAt: null,
        },
      }),
    );
    let updateSessionTitle:
      | ((
          input: AgentSessionControlUpdateTitleInput,
        ) => Effect.Effect<AgentSessionTitleUpdateOutcome, HostError>)
      | null = null;
    const persistence = createWorkspaceSessionRuntimePersistence({
      sessionMcp: passthroughSessionMcpService(),
      naming: createNamingTestDependencies(),
      store,
      readOpenWorkspace: () => Effect.succeed(database.scope),
      settings: savedRepoSettingsReads(
        repoConfigFixture({
          workspaceId: ref.workspaceId,
          workspaceName: "Fairnest",
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: database.repoPath } }],
        }),
      ),
      checkoutReads: createTestRunnerPorts({
        git: createGitPortTestDouble({
          canonicalizePath: (value) => Effect.succeed(value),
          isGitRepository: () => Effect.succeed(true),
          readCheckout: (path: string) =>
            Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
          isRegisteredWorktree: () => Effect.succeed(true),
        }),
      }).checkoutReads,
      publishUpdated: () => Effect.void,
      operationGate: createWorkspaceSessionOperationGate(),
      sessionTitleGate: createWorkspaceSessionOperationGate(),
      updateRuntimeSessionTitle: (input) =>
        updateSessionTitle
          ? updateSessionTitle(input)
          : Effect.die(new Error("live title update is not wired")),
      reportRenameFailure: () => Effect.void,
    });
    const live = createAgentSessionLiveStateService({
      readModelPreferences: (_, id) => Effect.succeed({ name: id }),
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      adapterRegistry: createLiveSessionAdapterRegistry(),
      runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
      persistence: createInProcessSessionFacts(
        createSessionFactConsumer({
          workspace: persistence,
          readOpenWorkspace: () => Effect.succeed(null),
          tasks: { recordAgentSessionActivity: () => Effect.succeed(null) },
          turns: createMemoryAgentSessionTurnStore().store,
          publishActivityRecords: () => Effect.void,
          reportPersistenceFault: (_ref, message) => Effect.die(new Error(message)),
          log: () => Effect.void,
        }),
      ),
      faultLog: () => Effect.void,
      publish: () => {},
    });
    updateSessionTitle = (input) => live.updateSessionTitle(input);
    const harness = createRuntimeHarness();
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: live,
        prepareRuntime: harness.prepareRuntime,
      })(
        {
          kind: "opencode",
          runtimeProfileId: "opencode",
          runtimeId: "runtime-1",
          runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:43123" },
          startedAt: "2026-07-16T10:00:00.000Z",
          descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
        },
        ignoreObservationLoss,
      ),
    );
    await Effect.runPromise(live.registerRuntimeAdapter(prepared.adapter));
    await Effect.runPromise(
      live.resumeSession({
        resumeMode: "reattach",
        ...ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
      }),
    );
    const commands = createAgentSessionCommandService({
      sessionMcp: passthroughSessionMcpService(),
      prepareRolePolicy: prepareNoRolePolicy,
      goalRules: allowAllGoalCommands,
      taskWorkflows: builtinTaskWorkflows,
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
    await Effect.runPromise(
      commands.sendUserMessage({
        delivery: "new_turn",
        ...ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        parts: [{ kind: "text", text: "Name this chat" }],
      }),
    );
    const titleCalls = harness.controlCalls.filter((call) => call.operation === "title");
    expect(titleCalls).toHaveLength(1);
    expect(titleCalls[0]?.input).toMatchObject({
      externalSessionId: "native",
      title: acceptedMessageText,
    });
    expect((await Effect.runPromise(store.get(storeRef))).generatedTitle).toBe(acceptedMessageText);
  });
});
