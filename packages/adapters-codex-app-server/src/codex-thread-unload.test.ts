import { describe, expect, test } from "bun:test";
import type { CodexAppServerThread, CodexAppServerThreadItem } from "@openducktor/contracts";
import {
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexThreadFixture,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import type { CodexLocalSessionState } from "./codex-local-session-state";
import {
  codexAgentMessageItemFixture,
  codexCollabAgentToolCallFixture,
  codexCommandExecutionItemFixture,
  codexSubAgentActivityItemFixture,
  codexTurnFixture,
} from "./test-fixtures/codex-protocol";

const STARTED = "thread/start-runtime-live";
const CHILD = "child-thread";
const ref = codexSessionRuntimeRef;

const setup = (runtimeVersion: string | null = "codex-cli 0.179.0") => {
  const stream = createRuntimeStreamSubscription();
  const transport = new RecordingTransport("runtime-live", false);
  const failures: string[] = [];
  let historyItems: CodexAppServerThreadItem[] | null = [
    codexAgentMessageItemFixture({ id: "reply", text: "Done" }),
  ];
  let historyThread: Partial<CodexAppServerThread> = { status: { type: "idle" } };
  let beforeUnsubscribe = Promise.resolve();
  let titlesFail = false;
  const request = transport.request.bind(transport);
  transport.request = async (input, onResponse?: () => void) => {
    const answer = await request(input, onResponse);
    if (input.method === "thread/unsubscribe") await beforeUnsubscribe;
    if (input.method === "thread/name/set" && titlesFail) throw new Error("name failed");
    if (input.method === "thread/resume" && input.params.threadId === STARTED)
      return { ...answer, thread: codexThreadFixture({ id: STARTED, status: { type: "idle" } }) };
    if (input.method === "thread/read")
      return { thread: codexThreadFixture({ id: input.params.threadId, ...historyThread }) };
    if (input.method === "thread/turns/list" && input.params.limit !== 1)
      return {
        data: historyItems
          ? [codexTurnFixture({ id: "turn-1", status: "completed", items: historyItems })]
          : [],
        nextCursor: null,
        backwardsCursor: null,
      };
    return answer;
  };
  const { adapter } = createHarness({
    transportFactory: () => transport,
    subscribeEvents: stream.subscribeEvents,
    readRuntimeVersion: () => runtimeVersion,
    onThreadUnloadFailure: ({ error }) => failures.push(error.message),
  });
  const emit = async (message: Parameters<typeof stream.emitNotification>[0]) => {
    stream.emitNotification(message);
    await flushCodexAdapterWork();
  };
  const emitTurn = (method: "turn/started" | "turn/completed", threadId = STARTED) =>
    emit({
      method,
      params: {
        threadId,
        turn: codexTurnFixture({
          id: "turn-1",
          status: method === "turn/started" ? "inProgress" : "completed",
          items: [],
        }),
      },
    });
  return {
    adapter,
    transport,
    failures,
    emit,
    emitTurn,
    start: () => adapter.startSession(codexStartSessionInput()),
    runTurn: async () => {
      await emitTurn("turn/started");
      await emitTurn("turn/completed");
    },
    runTurnWithBackgroundCommand: async (threadId = STARTED) => {
      await emitTurn("turn/started", threadId);
      await emit({
        method: "item/started",
        params: {
          threadId,
          turnId: "turn-1",
          startedAtMs: Date.now(),
          item: codexCommandExecutionItemFixture({
            id: "dev",
            processId: "dev-process",
            status: "inProgress",
            exitCode: null,
            aggregatedOutput: null,
          }),
        },
      });
      await emitTurn("turn/completed", threadId);
    },
    spawnChild: () =>
      emit({
        method: "item/completed",
        params: {
          threadId: STARTED,
          turnId: "turn-1",
          completedAtMs: Date.now(),
          item: codexCollabAgentToolCallFixture({
            id: "spawn",
            senderThreadId: STARTED,
            tool: "spawnAgent",
            status: "completed",
            receiverThreadIds: [CHILD],
          }),
        },
      }),
    release: async (threadId = STARTED) => {
      await adapter.releaseSession(ref(threadId));
      await flushCodexAdapterWork();
    },
    called: (method: string) =>
      transport.calls.flatMap((call) =>
        call.method === method && "threadId" in call.params ? [call.params.threadId] : [],
      ),
    setHistory: (
      items: CodexAppServerThreadItem[] | null,
      thread: Partial<CodexAppServerThread> = {},
    ): void => {
      historyItems = items;
      historyThread = { status: { type: "idle" }, ...thread };
    },
    failTitles: () => {
      titlesFail = true;
    },
    holdUnsubscribe: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      beforeUnsubscribe = promise;
      return resolve;
    },
  };
};

describe("unload of released Codex threads", () => {
  test("ends the subscription to a finished chat without subagents once", async () => {
    const codex = setup();
    await codex.start();
    await codex.runTurn();
    await codex.release();
    await codex.release();
    expect(codex.called("thread/unsubscribe")).toEqual([STARTED]);
    expect(codex.failures).toEqual([]);
  });

  test.each(["codex-cli 0.120.0", null])("keeps the thread with Codex %s", async (version) => {
    const codex = setup(version);
    await codex.start();
    await codex.runTurn();
    await codex.release();
    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a thread that never had a turn", async () => {
    const codex = setup();
    await codex.start();
    await codex.release();
    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a thread with a running turn or a background command", async () => {
    const running = setup();
    await running.start();
    await running.runTurn();
    await running.emitTurn("turn/started");
    await running.release();
    expect(running.called("thread/unsubscribe")).toEqual([]);

    const background = setup();
    await background.start();
    await background.runTurnWithBackgroundCommand();
    await background.release();
    expect(background.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a parent and its subagent, also when the subagent is released first", async () => {
    const codex = setup();
    await codex.start();
    await codex.emitTurn("turn/started");
    await codex.spawnChild();
    await codex.emitTurn("turn/completed");
    codex.setHistory([codexAgentMessageItemFixture({ id: "reply", text: "Done" })], {
      parentThreadId: STARTED,
    });
    await codex.adapter.resumeSession(ref(CHILD));
    await codex.adapter.loadSessionHistory(ref(CHILD));

    await codex.release(CHILD);
    await codex.release();

    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a reopened thread until its complete history shows no subagent", async () => {
    const unknown = setup();
    await unknown.adapter.resumeSession(ref("thread-idle"));
    await unknown.release("thread-idle");
    expect(unknown.called("thread/unsubscribe")).toEqual([]);

    const known = setup();
    known.setHistory([codexAgentMessageItemFixture({ id: "reply", text: "Done" })]);
    await known.adapter.resumeSession(ref("thread-idle"));
    await known.adapter.loadSessionHistory(ref("thread-idle"));
    await known.release("thread-idle");
    expect(known.called("thread/unsubscribe")).toEqual(["thread-idle"]);
  });

  test("keeps a reopened thread that stayed loaded, because a command of it can still run", async () => {
    const known = setup();
    await known.adapter.resumeSession(ref("thread-idle"));
    await known.runTurnWithBackgroundCommand("thread-idle");
    await known.release("thread-idle");

    // The turn can start a command after the release, when the adapter no longer follows it.
    const unknown = setup();
    await unknown.adapter.resumeSession(ref("thread-idle"));
    await unknown.emitTurn("turn/started", "thread-idle");
    await unknown.release("thread-idle");

    for (const codex of [known, unknown]) {
      await codex.adapter.resumeSession(ref("thread-idle"));
      await codex.adapter.loadSessionHistory(ref("thread-idle"));
      await codex.release("thread-idle");
      expect(codex.called("thread/unsubscribe")).toEqual([]);
    }
  });

  test("keeps an open thread whose session was replaced while a command runs", async () => {
    const codex = setup();
    const sessionScope = { kind: "repository", workspaceId: "repo" } as const;
    const chat = ref(STARTED, { sessionScope });
    await codex.adapter.startSession(codexStartSessionInput({ sessionScope }));
    await codex.runTurnWithBackgroundCommand();
    // A chat whose title update failed resumes its open thread again.
    codex.failTitles();
    const title = codex.adapter.updateSessionTitle({ ...chat, title: "Renamed" });
    expect(await title.catch((cause: Error) => cause.message)).toBe("name failed");
    await codex.adapter.resumeSession(chat);
    await codex.adapter.loadSessionHistory(chat);

    await codex.release();

    expect(codex.called("thread/resume")).toEqual([STARTED]);
    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("ends the subscription again after a reopen of an unloaded chat", async () => {
    const codex = setup();
    for (let round = 0; round < 2; round++) {
      await codex.adapter.resumeSession(ref("thread-idle"));
      await codex.adapter.loadSessionHistory(ref("thread-idle"));
      await codex.release("thread-idle");
    }
    expect(codex.called("thread/unsubscribe")).toEqual(["thread-idle", "thread-idle"]);
  });

  test.each<[string, CodexAppServerThreadItem, Partial<CodexAppServerThread>]>([
    [
      "an older subagent call",
      codexCollabAgentToolCallFixture({
        id: "spawn",
        senderThreadId: "thread-idle",
        tool: "spawnAgent",
        status: "completed",
        receiverThreadIds: [CHILD],
      }),
      {},
    ],
    [
      "a newer subagent call",
      codexSubAgentActivityItemFixture({
        id: "activity",
        agentThreadId: CHILD,
        kind: "completed",
      }),
      {},
    ],
    [
      "a parent thread",
      codexAgentMessageItemFixture({ id: "reply", text: "Done" }),
      { parentThreadId: "parent-thread" },
    ],
    [
      "a subagent source",
      codexAgentMessageItemFixture({ id: "reply", text: "Done" }),
      { source: { subAgent: "review" } },
    ],
  ])("keeps a reopened thread whose history names %s", async (_label, item, thread) => {
    const codex = setup();
    await codex.adapter.resumeSession(ref("thread-idle"));
    codex.setHistory([item], thread);
    expect(await codex.adapter.loadSessionHistory(ref("thread-idle"))).not.toEqual([]);
    await codex.release("thread-idle");
    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a reopened thread without a turn", async () => {
    const codex = setup();
    codex.setHistory(null);
    await codex.adapter.resumeSession(ref("thread-idle"));
    await codex.adapter.loadSessionHistory(ref("thread-idle"));
    await codex.release("thread-idle");
    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("keeps a thread that an open in progress opens again after the release", async () => {
    const codex = setup();
    const { localSessions }: { localSessions: CodexLocalSessionState } = codex.adapter;
    await codex.start();
    await codex.runTurn();
    const session = localSessions.get(STARTED);
    if (!session) throw new Error("Expected the started session.");
    const finishOpen = await localSessions.lockOpen(STARTED);

    await codex.release();
    localSessions.remember(session);
    finishOpen();
    await flushCodexAdapterWork();

    expect(codex.called("thread/unsubscribe")).toEqual([]);
  });

  test("reopens a thread only after Codex answered the end of its subscription", async () => {
    const codex = setup();
    await codex.start();
    await codex.runTurn();
    const answer = codex.holdUnsubscribe();
    await codex.release();

    const reopened = codex.adapter.resumeSession(ref(STARTED));
    await flushCodexAdapterWork();
    expect(codex.called("thread/resume")).toEqual([]);

    answer();
    await reopened;
    expect(codex.called("thread/resume")).toEqual([STARTED]);
  });

  test("releases the session and reports the failure when Codex refuses the request", async () => {
    const codex = setup();
    await codex.start();
    await codex.runTurn();
    codex.transport.unsubscribeError = new Error("transport closed");
    await codex.release();
    expect(codex.adapter.listLiveSessionSnapshots("runtime-live")).toEqual([]);
    expect(codex.failures).toEqual([
      `Codex could not unload the released thread '${STARTED}'. Its processes can stay open until the Codex runtime restarts. Cause: transport closed`,
    ]);
  });

  test("awaitDirectoryUnloads waits for in-flight unloads in that directory only", async () => {
    const codex = setup();
    await codex.start();
    await codex.runTurn();
    const answer = codex.holdUnsubscribe();
    await codex.release();

    // Unrelated directories do not wait on the pending unload.
    await codex.adapter.awaitDirectoryUnloads("/other");

    let settled = false;
    const waiting = codex.adapter.awaitDirectoryUnloads(ref().workingDirectory).then(() => {
      settled = true;
    });
    await flushCodexAdapterWork();
    expect(settled).toBe(false);

    answer();
    await waiting;
    expect(settled).toBe(true);
  });
});
