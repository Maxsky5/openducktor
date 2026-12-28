import { createTestRunnerPorts } from "../../../test-support/test-runner-ports";
import { passthroughSessionMcpService } from "../../../test-support/agent-asset-test-doubles";
import { BUILTIN_TASK_ASSIGNMENT } from "../../../application/tasks/task-workflows";
import { createSqliteSideChatStore } from "../../../adapters/sqlite/sqlite-side-chat-store";
import { expect, test } from "bun:test";
import { createMemoryAgentSessionTurnStore } from "../../../ports/agent-session-turn-store.test-support";
import { disabledNamingService } from "../../../test-support/naming-test-doubles";
import type { AgentSessionLiveEnvelope, AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { createSqliteTaskRepository } from "../../../adapters/sqlite/sqlite-task-repository";
import { createSqliteHostDatabaseManager } from "../../../adapters/sqlite/sqlite-task-repository-context";
import {
  createSqliteTaskStoreHarness,
  openHostDatabaseTestConnection,
} from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import { createHostEventBus } from "../../../events/host-event-bus";
import { createAgentSessionRecord } from "../../../ports/task-store-port-contract-fixtures";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { createNodeWorkspaceSessionPersistence } from "./node-workspace-session-persistence";
import { createInProcessSessionFacts } from "../../../application/agent-sessions/test-support/in-process-session-facts";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";

test("activity still saves after another host closes the running session's task", async () => {
  const fixture = await createHarness();
  const { database, session, ref, records, observe } = fixture;
  const secondHost = createSqliteHostDatabaseManager({
    configDir: database.configDir,
    taskWorkflows: builtinTaskWorkflows,
    openConnection: openHostDatabaseTestConnection,
  });
  const secondStore = createSqliteTaskRepository({
    contextProvider: secondHost.withDatabase,
    now: () => new Date("2026-06-10T10:02:00.000Z"),
  });
  try {
    const task = await Effect.runPromise(
      database.store.createTask({
        ...database.scope,
        status: "open",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title: "Running session", issueType: "task", priority: 2 },
      }),
    );
    await Effect.runPromise(
      database.store.upsertAgentSession({
        ...database.scope,
        taskId: task.id,
        session,
        ownershipScope: workspaceSessionOwnership(database.scope),
      }),
    );
    const firstAt = Date.parse("2026-06-10T10:01:00.000Z");
    await observe(firstAt);
    expect(
      await Effect.runPromise(
        database.store.listAgentSessionsForTasks({
          ...database.scope,
          taskIds: [task.id],
        }),
      ),
    ).toEqual([{ taskId: task.id, agentSessions: [{ ...session, lastActivityAt: firstAt }] }]);
    expect(records).toEqual([
      {
        type: "task_session_records_updated",
        runnerId: TEST_RUNNER_ID,
        ...database.scope,
        taskId: task.id,
        agentSessions: [{ ...session, lastActivityAt: firstAt }],
      },
    ]);

    await Effect.runPromise(
      secondStore.transitionTask({
        ...database.scope,
        taskId: task.id,
        decide: () =>
          Result.succeed({ status: "closed", workflowId: "openducktor-spec-plan-build" }),
      }),
    );
    const closed = await Effect.runPromise(
      secondStore.getTask({ ...database.scope, taskId: task.id }),
    );
    const laterAt = Date.parse("2026-06-10T10:03:00.000Z");
    await observe(laterAt);
    expect(
      await Effect.runPromise(
        secondStore.listAgentSessionsForTasks({
          ...database.scope,
          taskIds: [task.id],
        }),
      ),
    ).toEqual([{ taskId: task.id, agentSessions: [{ ...session, lastActivityAt: laterAt }] }]);
    expect(records).toEqual([
      expect.objectContaining({ agentSessions: [{ ...session, lastActivityAt: firstAt }] }),
      {
        type: "task_session_records_updated",
        runnerId: TEST_RUNNER_ID,
        ...database.scope,
        taskId: task.id,
        agentSessions: [{ ...session, lastActivityAt: laterAt }],
      },
    ]);
    await observe(laterAt);
    await observe(firstAt);
    await observe(laterAt + 1, { ...ref, externalSessionId: "not-saved" });
    await observe(laterAt + 2, ref, "baseline");
    expect(records).toHaveLength(2);
    expect(
      await Effect.runPromise(
        secondStore.listAgentSessionsForTasks({ ...database.scope, taskIds: [task.id] }),
      ),
    ).toEqual([{ taskId: task.id, agentSessions: [{ ...session, lastActivityAt: laterAt }] }]);
    expect(
      await Effect.runPromise(database.store.getTask({ ...database.scope, taskId: task.id })),
    ).toEqual(closed);
  } finally {
    await Effect.runPromise(secondHost.dispose());
    await fixture.cleanup();
  }
});

const createHarness = async () => {
  const database = await createSqliteTaskStoreHarness();
  const records: Extract<AgentSessionLiveEnvelope, { type: "task_session_records_updated" }>[] = [];
  const eventBus = createHostEventBus({
    report: (failure) => {
      throw failure.cause;
    },
  });
  // The server publishes the saved records of an activity fact to its clients.
  eventBus.subscribe("openducktor://agent-session-live-event", (envelope) => {
    if (
      envelope.channel === "openducktor://agent-session-live-event" &&
      envelope.payload.type === "task_session_records_updated"
    )
      records.push(envelope.payload);
  });
  const { persistence, createFactConsumer } = createNodeWorkspaceSessionPersistence({
    sessionMcp: passthroughSessionMcpService(),
    taskStore: database.store,
    stores: {
      workspaceSessionStore: createSqliteWorkspaceSessionStore(database),
      sideChats: createSqliteSideChatStore(database.contextProvider),
      agentSessionTurnStore: createMemoryAgentSessionTurnStore().store,
    },
    readOpenWorkspace: () => Effect.succeed(database.scope),
    settings: {
      getLocalRepoConfig: () =>
        Effect.die(new Error("Activity must not read the runner checkout.")),
      readRepoSettings: () => Effect.die(new Error("unexpected repository settings read")),
    },
    naming: disabledNamingService,
    checkoutReads: createTestRunnerPorts({ git: createGitPortTestDouble({}) }).checkoutReads,
    eventBus,
    faultLog: () => Effect.void,
    updateRuntimeSessionTitle: () => Effect.succeed({ status: "renamed" }),
  });
  const session = createAgentSessionRecord({
    externalSessionId: "running-session",
    workingDirectory: `${database.repoPath}/worktree`,
  });
  const ref: AgentSessionLiveRef = { ...session, workspaceId: database.scope.workspaceId };
  const sessionFacts = createInProcessSessionFacts(
    createFactConsumer({
      reportPersistenceFault: (_ref, message) => Effect.die(new Error(message)),
    }),
  );
  const observe = (at: number, identity = ref, provenance: "baseline" | "live" = "live") =>
    Effect.runPromise(
      sessionFacts.observe(
        {
          type: "transcript_event",
          event: {
            type: "session_error",
            externalSessionId: identity.externalSessionId,
            sessionRef: identity,
            timestamp: new Date(at).toISOString(),
            message: "Runtime error",
          },
        },
        provenance,
      ),
    );
  return {
    database,
    records,
    session,
    ref,
    observe,
    cleanup: async () => {
      await Effect.runPromise(persistence.shutdown());
      await database.cleanup();
    },
  };
};
