import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionTranscriptEvent,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Deferred, Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../agent-sessions/live-session-adapter-registry";
import { createSqliteAgentSessionTurnStore } from "../../sqlite/sqlite-agent-session-turn-store";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../sqlite/sqlite-task-store-test-support";
import { createAgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { createSessionFactConsumer } from "../../../application/agent-sessions/session-fact-consumer";
import { BUILTIN_TASK_ASSIGNMENT } from "../../../application/tasks/task-workflows";
import { createSessionFactRunnerServices } from "../../../composition/node/runner/session-fact-runner-services";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";
import { createAgentSessionRecord } from "../../../ports/task-store-port-contract.test-support";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  unservedRunnerOperations,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../../test-support/service-test-doubles";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { createRemoteSessionFacts } from "./remote-session-facts";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";

let database: SqliteTaskStoreTestHarness;
const links: TestRunnerLink[] = [];
beforeEach(async () => {
  database = await createSqliteTaskStoreHarness();
});
afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  await database.cleanup();
});

/**
 * An embedded link whose runner journals the facts of a live state, and whose server saves them
 * in SQLite. Every server request dies, so a live publication that waits for the server fails.
 */
const openFactLink = async (
  gate: (fact: SessionFact) => Effect.Effect<void> = () => Effect.void,
) => {
  const task = await Effect.runPromise(
    database.store.createTask({
      workspaceId: database.workspaceId,
      status: "open",
      workflow: BUILTIN_TASK_ASSIGNMENT,
      task: { title: "Facts", issueType: "task", priority: 2 },
    }),
  );
  const session = createAgentSessionRecord({
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    startedAt: new Date(1_000).toISOString(),
    lastActivityAt: 2_000,
  });
  await Effect.runPromise(
    database.store.upsertAgentSession({
      workspaceId: database.workspaceId,
      ownershipScope: workspaceSessionOwnership({ workspaceId: database.workspaceId }),
      taskId: task.id,
      session,
    }),
  );
  const ref: AgentSessionLiveRef = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: database.workspaceId,
    runtimeKind: "codex",
    workingDirectory: session.workingDirectory,
    externalSessionId: session.externalSessionId,
  };
  const turns = createSqliteAgentSessionTurnStore(database);
  const serverEvents: AgentSessionLiveEnvelope[] = [];
  const linkFailures: string[] = [];
  let runnerFacts: ReturnType<typeof createSessionFactRunnerServices> | null = null;
  const consumer = createSessionFactConsumer({
    workspace: {
      recordActivity: () => Effect.void,
      recordObservedMessage: () => Effect.void,
      syncTitleAfterTurn: () => Effect.void,
    },
    readOpenWorkspace: () => Effect.succeed({ workspaceId: database.workspaceId }),
    tasks: database.store,
    turns,
    publishActivityRecords: (scope, records) =>
      Effect.sync(() => {
        serverEvents.push({ type: "task_session_records_updated", ...scope, ...records });
      }),
    reportPersistenceFault: (_ref, message) => Effect.die(new Error(message)),
    log: () => Effect.void,
  });
  const link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => {
      if (runnerFacts === null) throw new Error("The runner is not ready.");
      return {
        operations: { ...unservedRunnerOperations(), ...runnerFacts.operations },
        invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
      };
    },
    serverSide: () => ({
      requests: unservedServerRequests(),
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: (fact) => gate(fact).pipe(Effect.andThen(consumer.apply(fact))),
    }),
    reportFailure: (cause) => {
      linkFailures.push(cause instanceof Error ? cause.message : String(cause));
    },
  });
  links.push(link);
  const remote = createRemoteSessionFacts(
    link.serverEnd.runner,
    link.serverEnd.awaitJournalApplied,
  );
  const published: AgentSessionLiveEnvelope[] = [];
  const facts = createSessionFactRunnerServices(link.runnerEnd, () => live);
  runnerFacts = facts;
  const live = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission: { admit: (_kind, effect) => effect },
    persistence: facts.inputs.persistence,
    faultLog: () => Effect.void,
    publish: (envelope) => {
      published.push(envelope);
    },
  });
  const registration = live.createRuntimeRegistration({
    runtimeId: "runtime",
    runtimeKind: "codex",
    runtimeProfileId: "codex",
  });
  await Effect.runPromise(
    live.registerRuntimeAdapter(
      createAgentSessionRuntimeAdapterTestDouble(registration, {
        listSnapshots: () => Effect.succeed([]),
        listRetainedSnapshots: () => Effect.succeed([]),
      }),
    ),
  );
  const emit = (event: AgentSessionTranscriptEvent) =>
    Effect.runPromise(
      registration.runMutation(
        Effect.succeed({ value: undefined, changes: [{ type: "transcript_event", event }] }),
      ),
    );
  const event = <
    Event extends Omit<
      AgentSessionTranscriptEvent,
      "sessionRef" | "externalSessionId" | "timestamp"
    >,
  >(
    input: Event,
    at: number,
  ) => ({
    ...input,
    sessionRef: ref,
    externalSessionId: ref.externalSessionId,
    timestamp: new Date(at).toISOString(),
  });
  const saved = async () =>
    (
      await Effect.runPromise(
        database.store.listAgentSessionsForTasks({
          workspaceId: database.workspaceId,
          taskIds: [task.id],
        }),
      )
    )[0]!.agentSessions[0]!;
  return {
    link,
    remote,
    ref,
    turns,
    emit,
    event,
    saved,
    published,
    serverEvents,
    linkFailures,
  };
};

describe("session facts over the runner link", () => {
  test("live changes become turn rows and activity without a server request", async () => {
    const h = await openFactLink();
    await h.emit(
      h.event(
        { type: "user_message", messageId: "user-1", message: "Hi", parts: [], state: "read" },
        3_000,
      ),
    );
    await h.emit(
      h.event({ type: "assistant_message", messageId: "answer", message: "Done" }, 4_000),
    );
    await h.emit(h.event({ type: "session_idle", turnOutcome: "completed" }, 5_000));
    // Every live change went out before the server applied its facts.
    expect(h.published.map(({ type }) => type)).toEqual([
      "transcript_event",
      "transcript_event",
      "transcript_event",
    ]);

    await Effect.runPromise(
      Effect.flatMap(h.link.runnerEnd.journal.lastCursor(), h.link.serverEnd.awaitJournalApplied),
    );

    expect(await Effect.runPromise(h.turns.listTurns(h.ref))).toMatchObject([
      {
        userMessageId: "user-1",
        startedAt: new Date(3_000).toISOString(),
        end: {
          completedAt: new Date(4_000).toISOString(),
          outcome: "completed",
          durationMs: 1_000,
          finalMessageId: "answer",
        },
      },
    ]);
    expect((await h.saved()).lastActivityAt).toBe(5_000);
    expect(h.linkFailures).toEqual([]);
    // The server publishes the saved records itself.
    expect(h.serverEvents.at(-1)).toMatchObject({
      type: "task_session_records_updated",
      agentSessions: [{ lastActivityAt: 5_000 }],
    });
  });

  test("a history turn read waits until the server applied the facts of the runner", async () => {
    const release = Deferred.makeUnsafe<void>();
    const h = await openFactLink((fact) =>
      fact.kind === "turn_ended" ? Deferred.await(release) : Effect.void,
    );
    await h.emit(
      h.event(
        { type: "user_message", messageId: "user-1", message: "Hi", parts: [], state: "read" },
        3_000,
      ),
    );
    await h.emit(h.event({ type: "session_idle", turnOutcome: "completed" }, 5_000));
    let read = false;
    const turns = Effect.runPromise(h.remote.withJournalTurnReads(h.turns).listTurns(h.ref)).then(
      (result) => {
        read = true;
        return result;
      },
    );
    await Bun.sleep(20);
    expect(read).toBe(false);

    Deferred.doneUnsafe(release, Effect.void);

    expect(await turns).toMatchObject([{ userMessageId: "user-1", end: { outcome: "completed" } }]);
  });

  test("the shutdown drain seals the journal and waits for its last fact", async () => {
    const release = Deferred.makeUnsafe<void>();
    const h = await openFactLink((fact) =>
      fact.kind === "turn_ended" ? Deferred.await(release) : Effect.void,
    );
    await h.emit(
      h.event(
        { type: "user_message", messageId: "user-1", message: "Hi", parts: [], state: "read" },
        3_000,
      ),
    );
    // A runtime stop finishes the turn just before the drain.
    await h.emit(
      h.event(
        {
          type: "session_turn_finished",
          completionId: "stop",
          messageIds: [],
          turnOutcome: "interrupted",
        },
        5_000,
      ),
    );
    let drained = false;
    const drain = Effect.runPromise(h.remote.drainJournal()).then(() => {
      drained = true;
    });
    await Bun.sleep(20);
    expect(drained).toBe(false);

    Deferred.doneUnsafe(release, Effect.void);
    await drain;

    expect(await Effect.runPromise(h.turns.listTurns(h.ref))).toMatchObject([
      { userMessageId: "user-1", end: { outcome: "interrupted" } },
    ]);
    const sealedAt = await Effect.runPromise(h.link.runnerEnd.journal.lastCursor());
    await h.emit(h.event({ type: "session_error", message: "Late" }, 6_000));
    expect(await Effect.runPromise(h.link.runnerEnd.journal.lastCursor())).toBe(sealedAt);
    expect(h.linkFailures).toEqual([
      "The sealed session fact journal refused a session_activity fact.",
    ]);
  });
});
