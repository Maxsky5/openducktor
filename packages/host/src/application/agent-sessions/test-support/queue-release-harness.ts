import type {
  AgentSessionActivity,
  AgentSessionGoal,
  AgentSessionHistoryMessage,
  AgentSessionLiveEnvelope,
  AgentTurnOutcome,
} from "@openducktor/contracts";
import { RUNNER_DURABLE_JOURNAL, type SessionFact } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { createSqliteAgentSessionTurnStore } from "../../../adapters/sqlite/sqlite-agent-session-turn-store";
import { createSqliteSessionFactCommit } from "../../../adapters/sqlite/sqlite-session-fact-commit";
import { createSqliteSessionMessageQueueStore } from "../../../adapters/sqlite/sqlite-session-message-queue-store";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import { HostOperationError } from "../../../effect/host-errors";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import {
  createRunnerSettingsTestDouble,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { createFixedRuntimeSettingsConfig } from "../../../test-support/runtime-settings-config";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { runnerFailure } from "../../runners/runner-failure";
import { createRunnerRecovery } from "../../runners/runner-recovery";
import { createQueueReleaseCheck } from "../queue-release-check";
import { createLiveChangeQueueFeed } from "../server-message-queue-live";
import { createSessionFactConsumer } from "../session-fact-consumer";
import { createSessionFactProducer } from "../session-fact-producer";
import { createHarness, ref, scope, sessionState } from "./agent-message-delivery-harness";
import { inMemoryQueuePersistence } from "./in-memory-queue-persistence";

type TranscriptEvent = Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>["event"];

const run = Effect.runPromise;
const nothing = () => Effect.void;

/**
 * One saved session with a real server side: the queue, turn, and journal tables, the fact
 * consumer, the runner recovery, and the release check. The test plays the runner. It writes the
 * native history, starts and ends turns, and stops the runner, the server, or their link.
 */
export const createQueueReleaseHarness = async () => {
  const database = await createSqliteTaskStoreHarness({ workspaceId: ref.workspaceId });
  await run(database.store.diagnoseRepoStore(database.scope));
  await run(
    createSqliteWorkspaceSessionStore(database).create({
      ...database.scope,
      ownershipScope: workspaceSessionOwnership(database.scope),
      session: {
        id: "chat",
        runnerId: ref.runnerId,
        runtimeKind: ref.runtimeKind,
        externalSessionId: ref.externalSessionId,
        executionTarget: { kind: "local_repo_root", workingDirectory: ref.workingDirectory },
        roleSnapshot: null,
        selectedModel: null,
        generatedTitle: null,
        manualTitle: null,
        targetBranch: null,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: null,
      },
    }),
  );
  const turns = createSqliteAgentSessionTurnStore(database);
  const store = createSqliteSessionMessageQueueStore({
    withHostDatabase: database.withHostDatabase,
    withDatabase: database.contextProvider,
  });
  const journal = createSqliteSessionFactCommit(database.withHostDatabase);
  const consumer = createSessionFactConsumer({
    workspace: {
      recordActivity: nothing,
      recordObservedMessage: nothing,
      syncTitleAfterTurn: nothing,
    },
    readOpenWorkspace: () => Effect.succeed({ workspaceId: ref.workspaceId }),
    tasks: { recordAgentSessionActivity: () => Effect.succeed(null) },
    turns,
    publishActivityRecords: nothing,
    reportPersistenceFault: (_ref, message) => Effect.die(new Error(message)),
    log: (message) => Effect.die(new Error(message)),
  });

  // The runner. Its journal keeps each fact until the server applies it.
  const facts: SessionFact[] = [];
  const history: AgentSessionHistoryMessage[] = [];
  const createProducer = () =>
    createSessionFactProducer(
      (fact) => Effect.sync(() => void facts.push(fact)),
      () => false,
    );
  let producer = createProducer();
  /** The live session of the runtime. A runtime that stopped has none. */
  let session: Parameters<typeof sessionState>[0] | null = { activity: "idle" };
  let connected = false;
  let historyReads = 0;
  let historyFailure: string | null = null;
  let clock = Date.parse("2026-12-23T10:00:00.000Z");
  const timestamp = () => new Date((clock += 1_000)).toISOString();

  const startServer = () => {
    const delivery = createHarness(
      undefined,
      inMemoryQueuePersistence({
        store,
        checkRelease: createQueueReleaseCheck({
          turns,
          live: {
            read: () =>
              Effect.sync(() =>
                session
                  ? { type: "live" as const, session: sessionState(session) }
                  : { type: "missing" as const, ref },
              ),
          },
          history: () =>
            Effect.suspend(() => {
              historyReads += 1;
              return historyFailure === null
                ? Effect.succeed([...history])
                : Effect.fail(
                    new HostOperationError({ operation: "history", message: historyFailure }),
                  );
            }),
        }),
      }),
    );
    const runners = createTestRunnerRegistry([scope]);
    return {
      delivery,
      runners,
      registered: Effect.runSync(runners.registry.resolve(ref)),
      feed: createLiveChangeQueueFeed({
        observeChanges: (items) => delivery.service.observeChanges(items, true),
      }),
      apply: (_fact: SessionFact, _cursor: number): Effect.Effect<void, Error> => Effect.void,
    };
  };
  let server = startServer();

  const applyFacts = async () => {
    for (
      let cursor = await run(journal.applied(ref.runnerId));
      cursor < facts.length;
      cursor += 1
    ) {
      const fact = facts[cursor];
      if (fact) await run(server.apply(fact, cursor + 1));
    }
  };

  /** Publishes one adapter batch. A lost link drops the events, and the journal keeps the facts. */
  const publish = async (...envelopes: AgentSessionLiveEnvelope[]) => {
    for (const envelope of envelopes) await run(producer.observe(envelope));
    if (!connected) return;
    await applyFacts();
    server.feed.openBatch();
    for (const envelope of envelopes) await run(server.feed.publish(envelope, Effect.void));
    await run(server.feed.closeBatch());
    await server.delivery.runBackground();
  };
  const upsert = (next: Parameters<typeof sessionState>[0]): AgentSessionLiveEnvelope => {
    session = next;
    return { type: "session_upsert", session: sessionState(next) };
  };
  const base = () => ({
    externalSessionId: ref.externalSessionId,
    sessionRef: ref,
    timestamp: timestamp(),
  });
  const transcript = (event: TranscriptEvent): AgentSessionLiveEnvelope => ({
    type: "transcript_event",
    event,
  });
  const accept = (text: string) =>
    transcript({
      ...base(),
      type: "user_message",
      messageId: `message-${text}`,
      submissionId: `submission-${text}`,
      message: text,
      parts: [{ kind: "text", text }],
      state: "read",
    });
  const addUserRow = (messageId: string, text: string) =>
    history.push({
      role: "user",
      messageId,
      timestamp: timestamp(),
      text,
      displayParts: [],
      state: "read",
      parts: [],
    });

  const connect = async () => {
    const { runners, delivery } = server;
    const connection = {
      ...server.registered,
      instanceId: crypto.randomUUID(),
      capabilities: [RUNNER_DURABLE_JOURNAL],
    };
    await run(runners.attach(connection, { appVersion: "1.0.0", platform: "linux" }));
    server.apply = consumer.forRunner({
      connection,
      authorize: nothing,
      journal,
      delivery: delivery.service,
      sideChats: undefined,
      peers: { notify: nothing },
    });
    connected = true;
    const checkouts = createWorkspaceCheckoutsTestDouble([
      { workspaceId: scope.workspaceId, repoPath: ref.workingDirectory, worktreeBasePath: null },
    ]);
    const { recover } = createRunnerRecovery({
      runners,
      runner: {
        lifecycle: { start: nothing },
        sessionFacts: { awaitJournal: () => Effect.promise(applyFacts) },
        runnerSettings: {
          ...createRunnerSettingsTestDouble(checkouts, undefined, {
            defaultWorktreeBasePath: () => "/trees",
          }),
          applyRunnerSettings: nothing,
        },
      },
      settingsConfig: createFixedRuntimeSettingsConfig("codex", "codex"),
      pendingTasks: () => Effect.succeed([]),
      taskPlacement: { reconcile: nothing },
      sideChats: undefined,
      live: {
        readStartedRoots: () => Effect.succeed([]),
        refresh: () =>
          delivery.service.observeChanges([
            {
              type: "snapshot",
              ...scope,
              messageQueues: [],
              sessions: session ? [sessionState(session)] : [],
            },
          ]),
        list: () => Effect.sync(() => (session ? [sessionState(session)] : [])),
      },
      messageDelivery: delivery.service,
      logFailure: (message) => Effect.die(new Error(message)),
    });
    await run(recover(connection, nothing));
    await delivery.runBackground();
  };
  await connect();

  const loseLink = () => {
    connected = false;
    server.delivery.service.holdRunner(ref.runnerId);
  };

  return {
    /** The runtime reads a user message, which starts a turn. */
    prompt: (text: string) => {
      addUserRow(`message-${text}`, text);
      return publish(accept(text), upsert({ activity: "running" }));
    },
    /** A manual compaction is an accepted message, but the native history keeps only a notice. */
    compact: () => {
      history.push({
        role: "system",
        messageId: "compaction",
        timestamp: timestamp(),
        text: "Session compacted",
        parts: [],
      });
      return publish(accept("compact"), upsert({ activity: "running" }));
    },
    /** The runtime continues a turn that stopped. It reports no user message. */
    continueTurn: () => publish(upsert({ activity: "running" })),
    /** The runtime works on its goal. The goal command is no user message. */
    workOnGoal: (goal: AgentSessionGoal) => publish(upsert({ activity: "running", goal })),
    /** The user answers a question, which the native history keeps as a user row with its own ID. */
    askAndAnswer: async () => {
      await publish(upsert({ activity: "waiting_for_question", blocked: true }));
      addUserRow("native-answer", "");
      await publish(upsert({ activity: "running" }));
    },
    usageLimit: () =>
      publish(
        transcript({
          ...base(),
          type: "turn_error",
          message: "Usage limit reached.",
          messageId: "limit",
          usageLimit: {},
        }),
      ),
    /** The turn ends, and the session is idle after it. */
    end: (
      turnOutcome: AgentTurnOutcome = "completed",
      {
        goal,
        activity = "idle",
      }: { goal?: AgentSessionGoal; activity?: AgentSessionActivity } = {},
    ) => {
      const next = { activity, ...(goal && { goal }) };
      return publish(
        transcript({
          ...base(),
          type: "session_turn_finished",
          completionId: crypto.randomUUID(),
          messageIds: [],
          turnOutcome,
        }),
        upsert(next),
        ...(activity === "idle" ? [transcript({ ...base(), type: "session_idle" })] : []),
      );
    },
    /** Sends a message while a turn runs, so it waits in the queue. */
    queue: async (text: string) => {
      server.delivery.outcomes.push("busy");
      const result = await server.delivery.submit(text);
      server.delivery.calls.length = 0;
      return result.kind;
    },
    submit: (text: string) => server.delivery.submit(text),
    /** The link breaks after the runtime took the message and before its reply. */
    submitOverLostLink: async (text: string) => {
      server.delivery.outcomes.push(runnerFailure(ref.runnerId, "outcome_unknown"));
      server.delivery.setOnSend(loseLink);
      const result = await server.delivery.submit(text);
      server.delivery.setOnSend(() => {});
      server.delivery.calls.length = 0;
      return result.kind;
    },
    submitGoal: async (objective: string) => {
      server.delivery.outcomes.push("command_without_turn");
      await server.delivery.submitGoal(objective);
      server.delivery.calls.length = 0;
    },
    stop: () => run(server.delivery.service.pauseForStop(ref)),
    resumeQueue: async () => {
      await server.delivery.manage({ kind: "resume" });
      await server.delivery.runBackground();
    },
    loseLink,
    reconnect: connect,
    /** The runner process dies with its runtimes. The next one has no live session. */
    crashRunner: () => {
      loseLink();
      session = null;
      producer = createProducer();
    },
    /** The server saves the journaled facts, but stops before it reads the live events. */
    commitFacts: applyFacts,
    /** The server process dies. The runner keeps its agents. */
    crashServer: async () => {
      connected = false;
      server = startServer();
      await run(server.delivery.service.initialize());
    },
    /** The user opens the chat, and the runtime attaches its session again. */
    openChat: async () => {
      await publish(upsert({ activity: "idle" }));
      server.delivery.service.observeAttached(ref);
      await server.delivery.runBackground();
    },
    failHistory: (message: string | null) => {
      historyFailure = message;
    },
    sent: () => server.delivery.sentTexts(),
    waiting: () => server.delivery.queueTexts(),
    pause: () => server.delivery.pause(),
    savedPause: () => run(store.read(ref)).then((saved) => saved?.pause ?? null),
    historyReads: () => historyReads,
    cleanup: database.cleanup,
  };
};
