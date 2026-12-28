import { describe, expect, jest, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import {
  agentSessionTranscriptEventSchema,
  type CodexAppServerTurnStartResult,
} from "@openducktor/contracts";
import {
  type AgentEvent,
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
} from "@openducktor/core";
import {
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexTurnFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  createTranscriptRecorder,
  failureOf,
  flushCodexAdapterWork,
  readLiveSession,
} from "./codex-app-server-adapter.test-harness";
import type { CodexSubagentLinkState } from "./codex-subagent-link-state";
import type { CodexThreadStates } from "./codex-thread-states";
import { CodexMessageAcceptedError, type CodexLiveSessionMutation } from "./index";
import {
  codexAgentMessageItemFixture,
  codexCollabAgentToolCallFixture,
  codexCommandExecutionItemFixture,
  codexTokenUsageFixture,
  codexUserMessageItemFixture,
} from "./test-fixtures/codex-protocol";
import {
  encodeCodexAsyncQuestionReplies,
  parseCodexAsyncQuestionSkipIds,
} from "./codex-async-questions";
import { toCodexTurnInputList } from "./codex-user-inputs";
import { LIVE_ITEM_UPDATE_INTERVAL_MS } from "./codex-live-item-updates";

type EmitNotification = ReturnType<typeof createRuntimeStreamSubscription>["emitNotification"];

const emitAsyncQuestion = (
  emitNotification: EmitNotification,
  id: string,
  questions: Array<{ title: string; options: string[] | null }>,
): void =>
  emitNotification({
    method: "item/completed",
    params: {
      threadId: "thread/start-runtime-live",
      turnId: "turn-live",
      completedAtMs: 1_777_766_419_650,
      item: codexAgentMessageItemFixture({
        id,
        phase: "commentary",
        text: questions.map(({ title }) => title).join("\n"),
        delivery: "async",
        questions,
      }),
    },
  });

const emitUserMessage = (
  emitNotification: EmitNotification,
  id: string,
  text: string,
  turnId = "turn-live",
): void =>
  emitNotification({
    method: "item/completed",
    params: {
      threadId: "thread/start-runtime-live",
      turnId,
      completedAtMs: 1_777_766_419_700,
      item: codexUserMessageItemFixture({
        id,
        content: [{ type: "text", text, text_elements: [] }],
      }),
    },
  });

/** Starts the default session and records its transcript events. */
const startRecordedSession = async (options: { deferTurnStart?: boolean } = {}) => {
  const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
  const { events, onLiveSessionMutation } = createTranscriptRecorder();
  const { adapter, transports } = createHarness(
    { subscribeEvents, onLiveSessionMutation },
    options,
  );
  await adapter.startSession(codexStartSessionInput());
  return { adapter, transports, emitNotification, events };
};

describe("CodexAppServerAdapter streaming", () => {
  test("keeps asynchronous questions pending without blocking the turn and sends contextual replies", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const { events, onLiveSessionMutation } = createTranscriptRecorder();
    const failures: unknown[] = [];
    const { adapter, transports } = createHarness(
      {
        subscribeEvents,
        onLiveSessionMutation: (mutation) => {
          for (const event of mutation.transcriptEvents) {
            agentSessionTranscriptEventSchema.parse(event);
          }
          onLiveSessionMutation(mutation);
          mutations.push(mutation);
        },
        onRuntimeEventQueueFailure: ({ error }) => {
          failures.push(error);
        },
      },
      { deferTurnStart: true },
    );
    await adapter.startSession(codexStartSessionInput());

    emitNotification({
      method: "thread/status/changed",
      params: {
        threadId: "thread/start-runtime-live",
        status: { type: "active", activeFlags: [] },
      },
    });
    emitAsyncQuestion(emitNotification, "async-question-1", [
      {
        title: "Which environment should I use?",
        options: ["Staging", "Production"],
      },
    ]);
    await flushCodexAdapterWork();

    const questionItemId = '["request_user_input_async","async-question-1",0]';
    expect(events.some((event) => event.type === "assistant_message")).toBe(false);
    expect(await readLiveSession(adapter)).toMatchObject({
      activity: "running",
      pendingQuestions: [
        expect.objectContaining({ requestId: "async-question-1", blocking: false }),
      ],
    });

    const nativeReply = encodeCodexAsyncQuestionReplies([
      {
        questionItemId,
        question: "Which environment should I use?",
        answer: "Staging",
      },
    ]);
    const reply = adapter.replyQuestion({
      ...codexSessionRuntimeRef(),
      requestId: "async-question-1",
      answers: [["Staging"]],
    });
    await flushCodexAdapterWork();

    emitUserMessage(emitNotification, "early-native-async-reply", nativeReply);
    await flushCodexAdapterWork();

    expect(
      events.some(
        (event) =>
          event.type === "assistant_part" &&
          event.part.kind === "tool" &&
          event.part.tool === "request_user_input" &&
          event.part.status === "completed",
      ),
    ).toBe(false);
    expect(await readLiveSession(adapter)).toMatchObject({
      pendingQuestions: [expect.objectContaining({ requestId: "async-question-1" })],
    });
    mutations.length = 0;

    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-accepted", items: [], status: "inProgress" }),
    });
    const accepted = await reply;
    await flushCodexAdapterWork();

    const turnStarts = transport.calls.filter((call) => call.method === "turn/start");
    expect(turnStarts).toHaveLength(1);
    const turnStart = turnStarts?.[0];
    expect(turnStart?.params).toMatchObject({
      input: [
        {
          type: "text",
          text: nativeReply,
        },
      ],
    });
    expect(await readLiveSession(adapter)).toMatchObject({ pendingQuestions: [] });

    expect(accepted).toMatchObject({
      type: "user_message",
      message: "> Which environment should I use?\n\nStaging",
    });
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);
    expect(
      events.filter(
        (event) =>
          event.type === "assistant_part" &&
          event.part.kind === "tool" &&
          event.part.tool === "request_user_input" &&
          event.part.status === "completed",
      ),
    ).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(mutations).toContainEqual(
      expect.objectContaining({
        snapshotMode: "delta",
        snapshots: [expect.objectContaining({ pendingQuestions: [] })],
        transcriptEvents: expect.arrayContaining([
          expect.objectContaining({
            type: "assistant_part",
            part: expect.objectContaining({
              kind: "tool",
              tool: "request_user_input",
              status: "completed",
            }),
          }),
        ]),
      }),
    );
    expect(mutations.flatMap(({ transcriptEvents }) => transcriptEvents)).not.toContainEqual(
      expect.objectContaining({ type: "question_resolved" }),
    );

    const history = await adapter.loadSessionHistory(codexSessionRuntimeRef());
    if (accepted.type !== "user_message") throw new Error("Expected an accepted user reply.");
    expect(history.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({
        messageId: accepted.messageId,
        text: "> Which environment should I use?\n\nStaging",
        resolvedQuestionRequestIds: ["async-question-1"],
      }),
    ]);
    expect(history).toContainEqual(
      expect.objectContaining({
        messageId: "codex-question-async-question-1",
        parts: [
          expect.objectContaining({
            kind: "tool",
            status: "completed",
            metadata: expect.objectContaining({
              answers: { [questionItemId]: { answers: ["Staging"] } },
            }),
          }),
        ],
      }),
    );

    emitUserMessage(emitNotification, "late-native-async-reply", nativeReply, "turn-accepted");
    await flushCodexAdapterWork();
    const echoedHistory = await adapter.loadSessionHistory(codexSessionRuntimeRef());
    expect(echoedHistory.filter((message) => message.role === "user")).toEqual(
      history.filter((message) => message.role === "user"),
    );
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);
  });

  test("retains acceptance when publishing a completed background reply fails", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        if (mutation.transcriptEvents.some((event) => event.type === "assistant_part")) {
          throw new Error("live update failed");
        }
      },
    });
    await adapter.startSession(codexStartSessionInput());

    emitAsyncQuestion(emitNotification, "async-question-live-update-failure", [
      { title: "Which environment should I use?", options: null },
    ]);
    await flushCodexAdapterWork();

    const error = await adapter
      .replyQuestion({
        ...codexSessionRuntimeRef(),
        requestId: "async-question-live-update-failure",
        answers: [["Staging"]],
      })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CodexMessageAcceptedError);
    expect(error).toMatchObject({
      message: "live update failed",
      acceptedMessage: {
        type: "user_message",
        message: "> Which environment should I use?\n\nStaging",
        resolvedQuestionRequestIds: ["async-question-live-update-failure"],
      },
    });
    expect(await readLiveSession(adapter)).toMatchObject({ pendingQuestions: [] });
  });

  test("rejects a second background reply while native admission is pending", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());

    emitAsyncQuestion(emitNotification, "async-question-claim", [
      { title: "Which environment should I use?", options: null },
    ]);
    await flushCodexAdapterWork();

    const reply = {
      ...codexSessionRuntimeRef(),
      requestId: "async-question-claim",
      answers: [["Staging"]],
    };
    const first = adapter.replyQuestion(reply);
    await flushCodexAdapterWork();

    await expect(adapter.replyQuestion(reply)).rejects.toThrow("already has a reply in flight");
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    expect(transport.calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
    transport.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-accepted", items: [], status: "inProgress" }),
    });
    await expect(first).resolves.toMatchObject({ type: "user_message" });
  });

  test("marks pending questions handled on a native ordinary user message", async () => {
    const { adapter, emitNotification, events } = await startRecordedSession();

    emitAsyncQuestion(emitNotification, "async-question-other-client", [
      { title: "Which environment should I use?", options: null },
    ]);
    await flushCodexAdapterWork();

    emitUserMessage(emitNotification, "other-client-message", "Use staging");
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "user_message",
        messageId: "other-client-message",
        resolvedQuestionRequestIds: ["async-question-other-client"],
      }),
    );
    expect(await readLiveSession(adapter)).toMatchObject({ pendingQuestions: [] });
  });

  test("resolves a question request from an IDE-wrapped live reply", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const { events, onLiveSessionMutation } = createTranscriptRecorder();
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        onLiveSessionMutation(mutation);
        mutations.push(mutation);
      },
    });
    await adapter.startSession(codexStartSessionInput());

    emitAsyncQuestion(emitNotification, "async-question-pair", [
      { title: "Which environment?", options: ["Staging", "Production"] },
      { title: "Which region?", options: ["Europe", "US"] },
    ]);
    await flushCodexAdapterWork();
    mutations.length = 0;

    const firstQuestionId = '["request_user_input_async","async-question-pair",0]';
    const reply = encodeCodexAsyncQuestionReplies([
      {
        questionItemId: firstQuestionId,
        question: "Which environment?",
        answer: "Staging",
      },
    ]);
    emitUserMessage(
      emitNotification,
      "ide-reply",
      `# Context from my IDE setup:\n\nWorkspace context.\n\n## My request for Codex:\n${reply}`,
    );
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "tool",
          tool: "request_user_input",
          toolType: "question",
          status: "completed",
        }),
      }),
    );
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);
    expect(mutations).toContainEqual(
      expect.objectContaining({
        snapshots: [expect.objectContaining({ pendingQuestions: [] })],
      }),
    );
    expect(await readLiveSession(adapter)).toMatchObject({ pendingQuestions: [] });
  });

  test.each([
    {
      label: "a contextual answer",
      answer: true,
    },
    {
      label: "an ordinary message",
      answer: false,
    },
  ])("retains pending questions when idle turn/start rejects $label", async ({ answer }) => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    emitAsyncQuestion(emitNotification, "async-question-rejected", [
      {
        title: "Which environment should I use?",
        options: ["Staging", "Production"],
      },
    ]);
    await flushCodexAdapterWork();

    const send = answer
      ? adapter.replyQuestion({
          ...codexSessionRuntimeRef(),
          requestId: "async-question-rejected",
          answers: [["Staging"]],
        })
      : adapter.sendUserMessage(
          codexUserMessageInput({ parts: [{ kind: "text", text: "Use the safest option" }] }),
        );
    await flushCodexAdapterWork();
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    if (answer) {
      const nativeReply = encodeCodexAsyncQuestionReplies([
        {
          questionItemId: '["request_user_input_async","async-question-rejected",0]',
          question: "Which environment should I use?",
          answer: "Staging",
        },
      ]);
      emitUserMessage(emitNotification, "early-rejected-native-reply", nativeReply);
      await flushCodexAdapterWork();
      expect(await readLiveSession(adapter)).toMatchObject({
        pendingQuestions: [expect.objectContaining({ requestId: "async-question-rejected" })],
      });
    }
    transport.turnStartDeferred.reject(
      new AgentSessionMessageRefusedError(new Error("turn start rejected")),
    );

    await expect(send).rejects.toThrow("turn start rejected");
    if (answer) {
      await expect(
        adapter.replyQuestion({
          ...codexSessionRuntimeRef(),
          requestId: "async-question-rejected",
          answers: [["Staging"]],
        }),
      ).rejects.toThrow("turn start rejected");
    }
    expect(await readLiveSession(adapter)).toMatchObject({
      pendingQuestions: [expect.objectContaining({ requestId: "async-question-rejected" })],
    });
    expect(events.some((event) => event.type === "user_message")).toBe(false);
    const history = await adapter.loadSessionHistory(codexSessionRuntimeRef());
    expect(history.some((message) => message.role === "user")).toBe(false);
    expect(
      history.some((message) =>
        message.parts.some((part) => part.kind === "tool" && part.status === "completed"),
      ),
    ).toBe(false);
  });

  test("suppresses a native user echo that arrives before turn admission", async () => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    const send = adapter.sendUserMessage({
      ...codexUserMessageInput({ parts: [{ kind: "text", text: "Use staging" }] }),
      resolvedQuestionRequestIds: ["history-question"],
    });
    await flushCodexAdapterWork();

    emitUserMessage(emitNotification, "native-echo", "Use staging");
    await flushCodexAdapterWork();
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);

    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-accepted", items: [], status: "inProgress" }),
    });
    const accepted = await send;
    await flushCodexAdapterWork();

    expect(accepted).toMatchObject({
      message: "Use staging",
      resolvedQuestionRequestIds: ["history-question"],
    });
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);
  });

  test("shows a native user message after rejected admission drops its echo reservation", async () => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    const send = adapter.sendUserMessage({
      ...codexUserMessageInput({ parts: [{ kind: "text", text: "Use staging" }] }),
      resolvedQuestionRequestIds: ["history-question"],
    });
    await flushCodexAdapterWork();
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnStartDeferred.reject(
      new AgentSessionMessageRefusedError(new Error("turn start rejected")),
    );
    await expect(send).rejects.toThrow("turn start rejected");

    emitUserMessage(emitNotification, "later-native-message", "Use staging");
    await flushCodexAdapterWork();

    expect(events.filter((event) => event.type === "user_message")).toEqual([
      expect.objectContaining({ messageId: "later-native-message", message: "Use staging" }),
    ]);
  });

  test("returns an ordinary message only after Codex answers turn/start", async () => {
    const { subscribeEvents } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    let settled = false;

    const send = adapter
      .sendUserMessage(codexUserMessageInput({ parts: [{ kind: "text", text: "Start now" }] }))
      .finally(() => {
        settled = true;
      });
    await flushCodexAdapterWork();
    expect(settled).toBe(false);

    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
    });

    const accepted = await send;
    expect(accepted.message).toBe("Start now");
    expect(
      transports.get("runtime-live")?.calls.findLast((call) => call.method === "turn/start")
        ?.params,
    ).toMatchObject({
      clientUserMessageId: accepted.messageId,
    });
  });

  test("reports an unknown result when turn/start fails without an answer and keeps its echo", async () => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    const send = failureOf(
      adapter.sendUserMessage(
        codexUserMessageInput({ parts: [{ kind: "text", text: "Use staging" }] }),
      ),
    );
    await flushCodexAdapterWork();
    emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
      },
    });
    await flushCodexAdapterWork();
    transports.get("runtime-live")?.turnStartDeferred.reject(new Error("Connection closed."));
    const failure = await send;

    expect(failure).toBeInstanceOf(AgentSessionMessageAcceptanceUnknownError);
    emitUserMessage(emitNotification, "native-echo", "Use staging");
    await flushCodexAdapterWork();

    expect(events.filter((event) => event.type === "user_message")).toEqual([
      expect.objectContaining({
        messageId:
          failure instanceof AgentSessionMessageAcceptanceUnknownError ? failure.messageId : null,
        message: "Use staging",
      }),
    ]);

    // The turn still runs, so a new turn waits.
    const nextTurn = await failureOf(
      adapter.sendUserMessage(
        codexUserMessageInput({ parts: [{ kind: "text", text: "Next turn" }] }),
      ),
    );
    expect(nextTurn).toBeInstanceOf(AgentSessionTurnActiveError);
  });

  test("keeps an early echo as proof of acceptance when turn/start later fails without an answer", async () => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    const send = adapter.sendUserMessage({
      ...codexUserMessageInput({ parts: [{ kind: "text", text: "Use staging" }] }),
      submissionId: "submission-1",
    });
    await flushCodexAdapterWork();
    emitUserMessage(emitNotification, "native-echo", "Use staging");
    await flushCodexAdapterWork();
    transports.get("runtime-live")?.turnStartDeferred.reject(new Error("Connection closed."));

    const accepted = await send;
    await flushCodexAdapterWork();

    expect(accepted).toMatchObject({ message: "Use staging", submissionId: "submission-1" });
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);

    // The accepted turn still runs, and the echo named its turn, so a steer targets that turn.
    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        parts: [{ kind: "text", text: "Also check prod" }],
        delivery: "steer",
      }),
    );
    const calls = transports.get("runtime-live")?.calls ?? [];
    expect(calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
    expect(calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Also check prod" }], []),
        expectedTurnId: "turn-live",
      },
    });
  });

  test("binds a new turn only to its own evidence when the previous turn ends during its request", async () => {
    const threadId = "thread/start-runtime-live";
    const { adapter, transports, emitNotification, events } = await startRecordedSession();
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    const emit = async (message: Parameters<typeof emitNotification>[0]) => {
      emitNotification(message);
      await flushCodexAdapterWork();
    };
    const emitTurn = (method: "turn/started" | "turn/completed", id: string) =>
      emit({
        method,
        params: {
          threadId,
          turn: codexTurnFixture({
            id,
            items: [],
            status: method === "turn/started" ? "inProgress" : "completed",
          }),
        },
      });
    const emitThreadIdle = () =>
      emit({ method: "thread/status/changed", params: { threadId, status: { type: "idle" } } });
    const idleCount = () => events.filter(({ type }) => type === "session_idle").length;
    const sessionActivity = () =>
      adapter
        .listLiveSessionSnapshots("runtime-live")
        .find(({ ref }) => ref.externalSessionId === threadId)?.activity;
    const send = (text: string, delivery: "steer" | "new_turn" = "new_turn") =>
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: threadId,
          parts: [{ kind: "text", text }],
          delivery,
        }),
      );

    transport.turnStartAnswer = async () => ({
      turn: codexTurnFixture({ id: "turn-1", items: [], status: "inProgress" }),
    });
    await send("First");
    await emitTurn("turn/started", "turn-1");
    // Codex reports the idle thread before the turn end, so the first turn settles early.
    await emitThreadIdle();
    expect(idleCount()).toBe(1);

    const answer = Promise.withResolvers<CodexAppServerTurnStartResult>();
    transport.turnStartAnswer = () => answer.promise;
    const second = send("Second");
    await flushCodexAdapterWork();
    // The end of the first turn arrives before the start of the second turn.
    await emitTurn("turn/completed", "turn-1");
    expect(idleCount()).toBe(1);
    expect(sessionActivity()).toBe("running");

    await emitTurn("turn/started", "turn-2");
    answer.resolve({ turn: codexTurnFixture({ id: "turn-2", items: [], status: "inProgress" }) });
    await second;

    await send("Also check prod", "steer");
    expect(transport.calls.findLast(({ method }) => method === "turn/steer")?.params).toEqual(
      expect.objectContaining({ expectedTurnId: "turn-2" }),
    );
    expect(idleCount()).toBe(1);
    expect(sessionActivity()).toBe("running");

    await emitThreadIdle();
    await emitTurn("turn/completed", "turn-2");
    expect(idleCount()).toBeGreaterThan(1);
    expect(sessionActivity()).toBe("idle");
  });

  test("ends an interrupted turn with an interrupted outcome", async () => {
    const ref = codexSessionRuntimeRef();
    const { emitNotification, events } = await startRecordedSession();

    emitNotification({
      method: "turn/completed",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn-live", items: [], status: "interrupted" }),
      },
    });
    await flushCodexAdapterWork();

    expect(events.filter((event) => event.type === "session_idle")).toEqual([
      expect.objectContaining({ turnOutcome: "interrupted" }),
    ]);
  });

  test("includes the background question in its item/completed snapshot", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        mutations.push(mutation);
      },
    });
    await adapter.startSession(codexStartSessionInput());

    emitAsyncQuestion(emitNotification, "async-question-notification", [
      {
        title: "Which environment should I use?",
        options: ["Staging", "Production"],
      },
    ]);
    await flushCodexAdapterWork();

    const mutation = mutations.findLast((candidate) =>
      candidate.snapshots.some((snapshot) => snapshot.pendingQuestions.length > 0),
    );
    expect(mutation?.snapshots).toMatchObject([
      {
        pendingQuestions: [
          expect.objectContaining({ requestId: "async-question-notification", blocking: false }),
        ],
      },
    ]);
  });

  test("skips only questions captured before an ordinary message receives native acceptance", async () => {
    const { adapter, transports, emitNotification } = await startRecordedSession({
      deferTurnStart: true,
    });
    await flushCodexAdapterWork();

    const emitQuestion = (id: string) =>
      emitAsyncQuestion(emitNotification, id, [{ title: `Question ${id}`, options: null }]);

    emitQuestion("async-question-before-send");
    await flushCodexAdapterWork();

    const send = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Use the safest option" }] }),
    );
    await flushCodexAdapterWork();

    emitQuestion("async-question-during-admission");
    await flushCodexAdapterWork();
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnStartDeferred.resolve({
      turn: codexTurnFixture({
        id: "turn-accepted",
        items: [],
        status: "inProgress",
      }),
    });

    const accepted = await send;
    const capturedQuestionRequestId = "async-question-before-send";
    expect(accepted).toMatchObject({
      resolvedQuestionRequestIds: [capturedQuestionRequestId],
    });
    const turnStart = transport.calls.findLast((call) => call.method === "turn/start");
    if (!turnStart || !Array.isArray(turnStart.params.input)) {
      throw new Error("Expected a turn/start call with user input.");
    }
    expect(parseCodexAsyncQuestionSkipIds(turnStart.params.input)).toEqual([
      capturedQuestionRequestId,
    ]);
    expect(await readLiveSession(adapter)).toMatchObject({
      pendingQuestions: [expect.objectContaining({ requestId: "async-question-during-admission" })],
    });
  });

  test.each(["image", "localImage"] as const)(
    "delivers streamed %s user messages with null detail without session errors",
    async (imageType) => {
      const { emitNotification, events } = await startRecordedSession();

      const image =
        imageType === "image"
          ? { type: imageType, url: "data:image/png;base64,AA==", detail: null }
          : { type: imageType, path: "/tmp/screenshot.png", detail: null };
      const params = {
        threadId: "thread/start-runtime-live",
        turnId: "turn-1",
        item: {
          type: "userMessage",
          id: "user-image-1",
          clientId: null,
          content: [{ type: "text", text: "Review this image", text_elements: [] }, image],
        },
      };
      emitNotification({
        method: "item/started",
        params: { ...params, startedAtMs: 1_000 },
      });
      emitNotification({
        method: "item/completed",
        params: { ...params, completedAtMs: 1_001 },
      });
      await flushCodexAdapterWork();

      expect(events.filter((event) => event.type === "session_error")).toEqual([]);
      const userMessages = events.filter((event) => event.type === "user_message");
      expect(userMessages).toEqual([
        expect.objectContaining({
          messageId: "user-image-1",
          parts: expect.arrayContaining([{ kind: "text", text: "Review this image" }]),
        }),
      ]);
      if (imageType === "localImage") {
        expect(userMessages[0]).toMatchObject({
          message: "Review this image",
          parts: [
            { kind: "text", text: "Review this image" },
            {
              kind: "attachment",
              attachment: {
                id: "codex-local-image:user-image-1:1",
                kind: "image",
                name: "screenshot.png",
                path: "/tmp/screenshot.png",
              },
            },
          ],
        });
      }
    },
  );

  test.each(["", "x".repeat(20_000)])(
    "appends command output after an empty or replayed start",
    async (prefix) => {
      const { emitNotification, events } = await startRecordedSession();
      await flushCodexAdapterWork();

      emitNotification({
        method: "item/started",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          startedAtMs: 1_783_196_401_000,
          item: codexCommandExecutionItemFixture({
            id: "command-1",
            status: "inProgress",
            exitCode: null,
            aggregatedOutput: prefix || null,
          }),
        },
      });
      emitNotification({
        method: "item/commandExecution/outputDelta",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          itemId: "command-1",
          delta: "first line\n",
        },
      });
      await flushCodexAdapterWork();

      const commandParts = events.flatMap((event) =>
        event.type === "assistant_part" &&
        event.part.kind === "tool" &&
        event.part.callId === "command-1"
          ? [event.part]
          : [],
      );
      expect(commandParts.at(-1)).toMatchObject({
        status: "running",
        output: prefix + "first line\n",
      });
      expect(events).not.toContainEqual(expect.objectContaining({ type: "session_error" }));
    },
  );

  test("sends the running output that waited for the interval to the host", async () => {
    const ref = codexSessionRuntimeRef();
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const hostEvents: AgentEvent[] = [];
    const outputs = () =>
      hostEvents.flatMap((event) =>
        event.type === "assistant_part" &&
        event.part.kind === "tool" &&
        event.part.callId === "command-1" &&
        event.part.output != null
          ? [event.part.output]
          : [],
      );
    let emptyMutations = 0;
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        hostEvents.push(...mutation.transcriptEvents);
        if (mutation.transcriptEvents.length === 0 && mutation.snapshots.length === 0) {
          emptyMutations += 1;
        }
      },
    });
    await adapter.startSession(codexStartSessionInput());
    await flushCodexAdapterWork();

    jest.useFakeTimers();
    try {
      emitNotification({
        method: "item/started",
        params: {
          threadId: ref.externalSessionId,
          turnId: "turn-live",
          startedAtMs: 1_783_196_401_000,
          item: codexCommandExecutionItemFixture({
            id: "command-1",
            status: "inProgress",
            exitCode: null,
            aggregatedOutput: null,
          }),
        },
      });
      for (const delta of ["one\n", "two\n", "three\n"]) {
        emitNotification({
          method: "item/commandExecution/outputDelta",
          params: {
            threadId: ref.externalSessionId,
            turnId: "turn-live",
            itemId: "command-1",
            delta,
          },
        });
      }
      await setImmediate();
      jest.advanceTimersByTime(LIVE_ITEM_UPDATE_INTERVAL_MS - 1);
      await setImmediate();
      expect(outputs()).toEqual(["one\n"]);

      jest.advanceTimersByTime(1);
      await setImmediate();
      expect(outputs()).toEqual(["one\n", "one\ntwo\nthree\n"]);
      // A chunk that waits for the interval changes nothing on the host, so it sends no update.
      expect(emptyMutations).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("shows no running output of a command that runs on after its turn", async () => {
    const ref = codexSessionRuntimeRef();
    const { emitNotification, events } = await startRecordedSession();
    await flushCodexAdapterWork();

    emitNotification({
      method: "item/started",
      params: {
        threadId: ref.externalSessionId,
        turnId: "turn-live",
        startedAtMs: 1_783_196_401_000,
        item: codexCommandExecutionItemFixture({
          id: "command-1",
          status: "inProgress",
          exitCode: null,
          aggregatedOutput: null,
        }),
      },
    });
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn-live", items: [], status: "completed" }),
      },
    });
    await flushCodexAdapterWork();
    const turnEndIndex = events.length;

    emitNotification({
      method: "item/commandExecution/outputDelta",
      params: {
        threadId: ref.externalSessionId,
        turnId: "turn-live",
        itemId: "command-1",
        delta: "finished\n",
      },
    });
    await flushCodexAdapterWork();

    // A running command update after the turn would show the session as working again.
    expect(events.slice(turnEndIndex)).not.toContainEqual(
      expect.objectContaining({ type: "assistant_part" }),
    );
  });

  test("rejects subagent reference sends before initializing a missing local session", async () => {
    const { adapter, transports } = createHarness();

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          parts: [
            {
              kind: "subagent_reference",
              subagent: {
                id: "reviewer",
                name: "reviewer",
                label: "Reviewer",
              },
            },
          ],
        }),
      ),
    ).rejects.toThrow("Codex app-server does not support 'subagent_reference' user message parts.");
    expect(transports.size).toBe(0);
  });

  test.each(["idle", "systemError"] as const)(
    "settles the failed turn when status changes to %s",
    async (type) => {
      const ref = codexSessionRuntimeRef();
      const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
      const mutations: CodexLiveSessionMutation[] = [];
      const { events, onLiveSessionMutation } = createTranscriptRecorder();
      const { adapter, transports } = createHarness(
        {
          subscribeEvents,
          onLiveSessionMutation: (mutation) => {
            onLiveSessionMutation(mutation);
            mutations.push(mutation);
          },
        },
        { deferTurnStart: true },
      );

      await adapter.startSession(codexStartSessionInput());
      await flushCodexAdapterWork();

      const firstSend = adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: ref.externalSessionId,
          parts: [{ kind: "text", text: "Start now" }],
        }),
      );
      await flushCodexAdapterWork();
      transports.get("runtime-live")?.turnStartDeferred.resolve({
        turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
      });
      await firstSend;
      await flushCodexAdapterWork();

      emitNotification({
        method: "thread/status/changed",
        params: {
          threadId: ref.externalSessionId,
          status: { type },
        },
      });
      await flushCodexAdapterWork();

      expect(await readLiveSession(adapter)).toMatchObject({
        activity: "idle",
      });
      const idle = events.find((event) => event.type === "session_idle");
      expect(idle).toBeDefined();
      expect(idle).not.toHaveProperty("turnOutcome");

      const message = "Selected model is at capacity. Please try a different model.";
      emitNotification({
        method: "turn/completed",
        params: {
          threadId: ref.externalSessionId,
          turn: codexTurnFixture({
            id: "turn-live",
            items: [],
            status: "failed",
            error: { message, codexErrorInfo: null, additionalDetails: null },
          }),
        },
      });
      await flushCodexAdapterWork();
      expect(events.filter((event) => event.type === "session_error")).toEqual([
        expect.objectContaining({ type: "session_error", message }),
      ]);
      expect(mutations.some((mutation) => mutation.fault !== undefined)).toBe(false);

      await adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: ref.externalSessionId,
          parts: [{ kind: "text", text: "Continue after idle" }],
        }),
      );

      const runtimeCalls = transports.get("runtime-live")?.calls ?? [];
      expect(runtimeCalls.filter((call) => call.method === "turn/steer")).toEqual([]);
      expect(runtimeCalls.filter((call) => call.method === "turn/start")).toHaveLength(2);
    },
  );

  test("ends a turn whose final answer is blank with an empty final message", async () => {
    const { emitNotification, events } = await startRecordedSession();
    await flushCodexAdapterWork();

    emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-blank", items: [], status: "inProgress" }),
      },
    });
    emitNotification({
      method: "item/completed",
      params: {
        threadId: "thread/start-runtime-live",
        turnId: "turn-blank",
        completedAtMs: 1_777_766_419_650,
        item: {
          type: "agentMessage",
          id: "agent-blank",
          phase: "final_answer",
          text: "",
          memoryCitation: null,
        },
      },
    });
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({
          id: "turn-blank",
          status: "completed",
          completedAt: 1_777_766_420,
          durationMs: 1_400,
          items: [],
        }),
      },
    });
    await flushCodexAdapterWork();

    // The frontend counts a turn as finished only after a final assistant message.
    expect(events.filter((event) => event.type === "assistant_message")).toMatchObject([
      { messageId: "agent-blank", message: "", durationMs: 1_400 },
    ]);
  });

  test("waits for turn completion timing before flushing a final assistant message", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const { events, onLiveSessionMutation } = createTranscriptRecorder();
    const { adapter, transports } = createHarness(
      {
        subscribeEvents,
        onLiveSessionMutation: (mutation) => {
          onLiveSessionMutation(mutation);
          mutations.push(mutation);
        },
      },
      { deferTurnStart: true },
    );

    await adapter.startSession(codexStartSessionInput());
    await flushCodexAdapterWork();

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Start now" }] }),
    );
    await flushCodexAdapterWork();
    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
    });
    await firstSend;
    await flushCodexAdapterWork();

    emitNotification({
      method: "item/completed",
      params: {
        threadId: "thread/start-runtime-live",
        turnId: "turn-live",
        completedAtMs: 1_777_766_419_650,
        item: {
          type: "agentMessage",
          id: "agent-idle-final",
          phase: "final_answer",
          text: "Done before idle.",
          memoryCitation: null,
        },
      },
    });
    emitNotification({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thread/start-runtime-live",
        turnId: "turn-live",
        tokenUsage: codexTokenUsageFixture(321),
      },
    });
    mutations.length = 0;
    emitNotification({
      method: "thread/status/changed",
      params: {
        threadId: "thread/start-runtime-live",
        status: { type: "idle" },
      },
    });
    await flushCodexAdapterWork();

    expect(events.some((event) => event.type === "assistant_message")).toBe(false);
    expect(events.some((event) => event.type === "session_idle")).toBe(false);
    expect(
      mutations.flatMap((mutation) => mutation.snapshots.map((snapshot) => snapshot.activity)),
    ).not.toContain("idle");

    emitNotification({
      method: "turn/completed",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({
          id: "turn-live",
          status: "completed",
          completedAt: 1_777_766_420,
          durationMs: 1_200,
          items: [],
        }),
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        message: "Done before idle.",
        forkPoint: { messageId: "agent-idle-final" },
        totalTokens: 321,
        durationMs: 1_200,
      }),
    );
    const assistantMessageIndex = events.findIndex((event) => event.type === "assistant_message");
    const sessionIdleIndex = events.findLastIndex((event) => event.type === "session_idle");
    expect(assistantMessageIndex).toBeGreaterThanOrEqual(0);
    expect(sessionIdleIndex).toBeGreaterThan(assistantMessageIndex);
    expect(events[sessionIdleIndex]).toMatchObject({
      type: "session_idle",
      turnOutcome: "completed",
    });
    expect(events.filter((event) => event.type === "assistant_message")).toHaveLength(1);
    expect(events.filter((event) => event.type === "session_idle")).toHaveLength(1);
    // Completion timing must not restart the turn through a backdated busy event.
    expect(events.filter((event) => event.type === "session_status")).toEqual([]);
    expect(
      mutations.flatMap((mutation) => mutation.snapshots.map((snapshot) => snapshot.activity)),
    ).toContain("idle");
    expect(
      mutations.flatMap((mutation) => mutation.transcriptEvents.map((event) => event.type)),
    ).toContain("assistant_message");
  });

  test("late old turn completion does not clear a newer active turn", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const firstTurnStart = Promise.withResolvers<CodexAppServerTurnStartResult>();
    const secondTurnStart = Promise.withResolvers<CodexAppServerTurnStartResult>();
    const pendingTurnStarts = [firstTurnStart, secondTurnStart];
    const { adapter, transports } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnStartAnswer = () => {
      const deferred = pendingTurnStarts.shift();
      if (!deferred) throw new Error("Unexpected extra turn/start request.");
      return deferred.promise;
    };

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Start first turn" }] }),
    );
    await flushCodexAdapterWork();
    emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-old", items: [], status: "inProgress" }),
      },
    });
    emitNotification({
      method: "thread/status/changed",
      params: {
        threadId: "thread/start-runtime-live",
        status: { type: "idle" },
      },
    });
    await flushCodexAdapterWork();

    const secondSend = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Start replacement turn" }] }),
    );
    await flushCodexAdapterWork();
    emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-new", items: [], status: "inProgress" }),
      },
    });
    await flushCodexAdapterWork();

    firstTurnStart.resolve({
      turn: codexTurnFixture({ id: "turn-old", items: [], status: "completed" }),
    });
    await firstSend;
    await flushCodexAdapterWork();

    expect(await readLiveSession(adapter)).toMatchObject({ activity: "running" });

    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        parts: [{ kind: "text", text: "Steer replacement turn" }],
        delivery: "steer",
      }),
    );

    secondTurnStart.resolve({
      turn: codexTurnFixture({ id: "turn-new", items: [], status: "inProgress" }),
    });
    await secondSend;

    expect(transport.calls.filter((call) => call.method === "turn/start")).toHaveLength(2);
    expect(transport.calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Steer replacement turn" }], []),
        expectedTurnId: "turn-new",
      },
    });
  });

  test("does not settle the active turn from idle status before the turn id is bound", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });

    await adapter.startSession(codexStartSessionInput());

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Start now" }] }),
    );
    await flushCodexAdapterWork();

    emitNotification({
      method: "thread/status/changed",
      params: {
        threadId: "thread/start-runtime-live",
        status: { type: "idle" },
      },
    });
    await flushCodexAdapterWork();

    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
    });
    await firstSend;
    await flushCodexAdapterWork();

    // Codex could not apply the new model to the running turn, so a steer reports the old model.
    const transport = transports.get("runtime-live");
    if (!transport) throw new Error("Expected the runtime transport.");
    transport.turnSettingsStatus = "targetUnavailable";
    await adapter.updateSessionModel({
      ...codexSessionRuntimeRef(),
      model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
    });
    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        parts: [{ kind: "text", text: "Keep steering" }],
        delivery: "steer",
      }),
    );

    expect(steered.model).toMatchObject({ modelId: "gpt-5", variant: "medium" });
    expect(transport.calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
    expect(transport.calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Keep steering" }], []),
        expectedTurnId: "turn-live",
      },
    });
  });

  test("does not repeat the native echo of a queued Codex user message", async () => {
    const { adapter, transports, emitNotification, events } = await startRecordedSession({
      deferTurnStart: true,
    });

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Start now" }] }),
    );
    await flushCodexAdapterWork();
    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-active", items: [], status: "inProgress" }),
    });
    expect(await firstSend).toMatchObject({ message: "Start now" });
    await flushCodexAdapterWork();

    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        parts: [{ kind: "text", text: "Also inspect failing tests" }],
        delivery: "steer",
      }),
    );
    expect(steered).toMatchObject({ message: "Also inspect failing tests" });

    expect(transports.get("runtime-live")?.calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Also inspect failing tests" }], []),
        expectedTurnId: "turn-active",
      },
    });

    emitUserMessage(
      emitNotification,
      "codex-user-queued-confirmed",
      "Also inspect failing tests",
      "turn-active",
    );
    await flushCodexAdapterWork();
    expect(events).not.toContainEqual(expect.objectContaining({ type: "session_error" }));
    expect(events.filter((event) => event.type === "user_message")).toEqual([]);
  });

  test.each([
    {
      label: "text with other white space",
      parts: [{ kind: "text", text: "Hello streamed Codex" }],
      content: [{ type: "text", text: "Hello   streamed\nCodex", text_elements: [] }],
      expected: { message: "Hello streamed Codex" },
    },
    {
      label: "a file reference",
      parts: [
        { kind: "text", text: "Inspect" },
        {
          kind: "file_reference",
          file: { id: "file-1", path: "/repo/src/app.ts", name: "app.ts", kind: "code" },
        },
      ],
      content: [
        { type: "text", text: "Inspect", text_elements: [] },
        { type: "mention", name: "app.ts", path: "/repo/src/app.ts" },
      ],
      expected: {
        parts: expect.arrayContaining([
          expect.objectContaining({
            kind: "file_reference",
            file: expect.objectContaining({ name: "app.ts" }),
          }),
        ]),
      },
    },
    {
      label: "a skill reference",
      parts: [
        { kind: "text", text: "Tell me the purpose of " },
        {
          kind: "skill_mention",
          skill: {
            id: "/skills/address-pr-comments/SKILL.md",
            name: "address-pr-comments",
            path: "/skills/address-pr-comments/SKILL.md",
          },
        },
      ],
      content: [
        { type: "text", text: "Tell me the purpose of ", text_elements: [] },
        { type: "text", text: "$address-pr-comments", text_elements: [] },
        {
          type: "skill",
          name: "address-pr-comments",
          path: "/skills/address-pr-comments/SKILL.md",
        },
      ],
      expected: {
        message: "Tell me the purpose of $address-pr-comments",
        parts: expect.arrayContaining([
          expect.objectContaining({
            kind: "skill_mention",
            skill: expect.objectContaining({ name: "address-pr-comments" }),
          }),
        ]),
      },
    },
  ] as const)(
    "does not repeat the native echo of a sent message with $label",
    async ({ parts, content, expected }) => {
      const { adapter, emitNotification, events } = await startRecordedSession();

      const accepted = await adapter.sendUserMessage(codexUserMessageInput({ parts: [...parts] }));
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-1",
          completedAtMs: 1_777_766_419_700,
          item: { id: "native-echo", type: "userMessage", clientId: null, content: [...content] },
        },
      });
      await flushCodexAdapterWork();

      expect(accepted).toMatchObject(expected);
      expect(events).not.toContainEqual(expect.objectContaining({ type: "session_error" }));
      expect(events.filter((event) => event.type === "user_message")).toEqual([]);
    },
  );

  test("returns sent image attachments with staged paths", async () => {
    const { adapter } = createHarness();

    await adapter.startSession(codexStartSessionInput());

    const accepted = await adapter.sendUserMessage(
      codexUserMessageInput({
        parts: [
          { kind: "text", text: "Inspect this screenshot" },
          {
            kind: "attachment",
            attachment: {
              id: "attachment-1",
              kind: "image",
              name: "Screenshot 2026-05-20 at 21.01.45.png",
              path: "/tmp/openducktor-local-attachments/staged-screenshot.png",
              mime: "image/png",
            },
          },
        ],
      }),
    );

    expect(accepted.parts).toContainEqual(
      expect.objectContaining({
        kind: "attachment",
        attachment: expect.objectContaining({
          kind: "image",
          name: "Screenshot 2026-05-20 at 21.01.45.png",
          path: "/tmp/openducktor-local-attachments/staged-screenshot.png",
        }),
      }),
    );
  });

  test("clears unmatched routed-child item timing when its retained parent is released", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const liveMutations: CodexLiveSessionMutation[] = [];
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        liveMutations.push(mutation);
      },
    });
    const parentThreadId = "thread-saved";
    const childThreadId = "child-thread";
    const grandchildThreadId = "grandchild-thread";
    const itemId = "reused-child-item";
    const grandchildItemId = "grandchild-item";
    const internals: {
      subagents: CodexSubagentLinkState;
      runtimeEvents: {
        startedItemTimestamps: CodexThreadStates<Map<string, number>>;
      };
    } = adapter;

    await adapter.resumeSession(codexSessionRuntimeRef(parentThreadId));
    internals.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId,
      childThreadId,
      itemId: "spawn-child",
      status: "running",
    });
    internals.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId: childThreadId,
      childThreadId: grandchildThreadId,
      itemId: "spawn-grandchild",
      status: "running",
    });
    emitNotification({
      method: "item/started",
      params: {
        threadId: childThreadId,
        turnId: "turn-before-release",
        startedAtMs: 1_783_196_401_000,
        item: codexCommandExecutionItemFixture({
          id: itemId,
          status: "inProgress",
          exitCode: null,
        }),
      },
    });
    emitNotification({
      method: "item/started",
      params: {
        threadId: grandchildThreadId,
        turnId: "grandchild-turn-before-release",
        startedAtMs: 1_783_196_401_500,
        item: codexCommandExecutionItemFixture({
          id: grandchildItemId,
          status: "inProgress",
          exitCode: null,
        }),
      },
    });
    await flushCodexAdapterWork();

    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", childThreadId),
    ).toEqual(new Map([[itemId, 1_783_196_401_000]]));
    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", grandchildThreadId),
    ).toEqual(new Map([[grandchildItemId, 1_783_196_401_500]]));

    await adapter.releaseSession(codexSessionRuntimeRef(parentThreadId));

    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", childThreadId),
    ).toBeUndefined();
    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", grandchildThreadId),
    ).toBeUndefined();
    expect(internals.subagents.routeForChild(childThreadId, "runtime-live")).toBeNull();

    await adapter.resumeSession(codexSessionRuntimeRef(parentThreadId));
    internals.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId,
      childThreadId,
      itemId: "spawn-child-reused",
      status: "running",
    });
    liveMutations.length = 0;
    emitNotification({
      method: "item/completed",
      params: {
        threadId: childThreadId,
        turnId: "turn-after-release",
        completedAtMs: 1_783_196_402_000,
        item: codexCommandExecutionItemFixture({
          id: itemId,
        }),
      },
    });
    await flushCodexAdapterWork();

    const completedPart = liveMutations
      .flatMap((mutation) => mutation.transcriptEvents)
      .flatMap((event) =>
        event.type === "assistant_part" &&
        event.part.kind === "tool" &&
        event.part.callId === itemId &&
        event.part.status === "completed"
          ? [event.part]
          : [],
      )
      .at(-1);
    expect(completedPart).toBeDefined();
    expect(completedPart).not.toHaveProperty("startedAtMs");
  });

  test("keeps routed item timing below a separately retained child lifecycle", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents });
    const parentThreadId = "thread-saved";
    const childThreadId = "retained-child-thread";
    const grandchildThreadId = "owned-grandchild-thread";
    const internals: {
      subagents: CodexSubagentLinkState;
      runtimeEvents: {
        startedItemTimestamps: CodexThreadStates<Map<string, number>>;
      };
    } = adapter;

    await adapter.resumeSession(codexSessionRuntimeRef(parentThreadId));
    await adapter.resumeSession(codexSessionRuntimeRef(childThreadId));
    internals.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId,
      childThreadId,
      itemId: "spawn-retained-child",
      status: "running",
    });
    internals.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId: childThreadId,
      childThreadId: grandchildThreadId,
      itemId: "spawn-owned-grandchild",
      status: "running",
    });
    for (const [threadId, itemId, startedAtMs] of [
      [childThreadId, "retained-child-item", 1_783_196_403_000],
      [grandchildThreadId, "owned-grandchild-item", 1_783_196_404_000],
    ] as const) {
      emitNotification({
        method: "item/started",
        params: {
          threadId,
          turnId: `turn-${threadId}`,
          startedAtMs,
          item: codexCommandExecutionItemFixture({
            id: itemId,
            status: "inProgress",
            exitCode: null,
          }),
        },
      });
    }
    await flushCodexAdapterWork();

    await adapter.releaseSession(codexSessionRuntimeRef(parentThreadId));

    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", childThreadId),
    ).toEqual(new Map([["retained-child-item", 1_783_196_403_000]]));
    expect(
      internals.runtimeEvents.startedItemTimestamps.get("runtime-live", grandchildThreadId),
    ).toEqual(new Map([["owned-grandchild-item", 1_783_196_404_000]]));

    await adapter.releaseSession(codexSessionRuntimeRef(childThreadId));

    for (const threadId of [childThreadId, grandchildThreadId]) {
      expect(
        internals.runtimeEvents.startedItemTimestamps.get("runtime-live", threadId),
      ).toBeUndefined();
    }
  });

  test("terminalizes orphaned spawns only at turn lifecycle boundaries", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { events, onLiveSessionMutation } = createTranscriptRecorder("thread-saved");
    const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });

    await adapter.resumeSession(codexSessionRuntimeRef("thread-saved"));

    emitNotification({
      method: "item/started",
      params: {
        threadId: "thread-saved",
        turnId: "turn-live",
        startedAtMs: 1_777_766_452_000,
        item: codexCollabAgentToolCallFixture({
          id: "spawn-live",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "thread-saved",
          prompt: "Review this change",
        }),
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "thread-saved",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "codex-subagent:thread-saved:spawn-live",
          status: "running",
          prompt: "Review this change",
        }),
      }),
    );

    emitNotification({
      method: "item/completed",
      params: {
        threadId: "thread-saved",
        turnId: "turn-live",
        completedAtMs: 1_777_766_452_021,
        item: {
          type: "agentMessage",
          id: "retry-message",
          phase: null,
          text: "The first spawn failed validation. Retrying now.",
          memoryCitation: null,
        },
      },
    });
    await flushCodexAdapterWork();

    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "thread-saved",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "codex-subagent:thread-saved:spawn-live",
          status: "error",
        }),
      }),
    );

    emitNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-saved",
        turn: codexTurnFixture({
          id: "turn-live",
          status: "failed",
          completedAt: 1_777_766_452,
          items: [],
        }),
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "thread-saved",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "codex-subagent:thread-saved:spawn-live",
          status: "error",
        }),
      }),
    );

    emitNotification({
      method: "item/started",
      params: {
        threadId: "thread-saved",
        turnId: "turn-without-followup",
        startedAtMs: 1_777_766_453_000,
        item: codexCollabAgentToolCallFixture({
          id: "spawn-without-followup",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "thread-saved",
          prompt: "Review another change",
        }),
      },
    });
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-saved",
        turn: codexTurnFixture({
          id: "turn-without-followup",
          status: "failed",
          completedAt: 1_777_766_454,
          items: [],
        }),
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "thread-saved",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "codex-subagent:thread-saved:spawn-without-followup",
          status: "error",
        }),
      }),
    );

    emitNotification({
      method: "item/started",
      params: {
        threadId: "thread-saved",
        turnId: "turn-settled-by-idle",
        startedAtMs: 1_777_766_455_000,
        item: codexCollabAgentToolCallFixture({
          id: "spawn-settled-by-idle",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "thread-saved",
          prompt: "Review a third change",
        }),
      },
    });
    emitNotification({
      method: "thread/status/changed",
      params: {
        threadId: "thread-saved",
        status: { type: "idle" },
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "thread-saved",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "codex-subagent:thread-saved:spawn-settled-by-idle",
          status: "error",
        }),
      }),
    );
  });
});
