import { describe, expect, jest, mock, test } from "bun:test";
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
  codexThreadFixture,
  codexThreadStartResultFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import type { CodexSubagentLinkState } from "./codex-subagent-link-state";
import {
  CodexMessageAcceptedError,
  type CodexAppServerAdapter,
  type CodexAppServerStreamEvent,
  type CodexJsonRpcRequest,
  type CodexJsonRpcTransport,
  type CodexLiveSessionMutation,
} from "./index";
import {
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

const observeSessionState = async (
  adapter: CodexAppServerAdapter,
  externalSessionId: string,
): Promise<() => void> => {
  const unsubscribe = await adapter.subscribeEvents(
    codexSessionRuntimeRef(externalSessionId),
    () => {},
  );
  await flushCodexAdapterWork();
  return unsubscribe;
};

describe("CodexAppServerAdapter streaming", () => {
  test("keeps asynchronous questions pending without blocking the turn and sends contextual replies", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const failures: unknown[] = [];
    const { adapter, transports } = createHarness(
      {
        subscribeEvents,
        onLiveSessionMutation: (mutation) => {
          for (const event of mutation.transcriptEvents) {
            agentSessionTranscriptEventSchema.parse(event);
          }
          mutations.push(mutation);
        },
        onRuntimeEventQueueFailure: ({ error }) => {
          failures.push(error);
        },
      },
      { deferTurnStart: true },
    );
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      emitNotification({
        method: "thread/status/changed",
        params: {
          threadId: "thread/start-runtime-live",
          status: { type: "active", activeFlags: [] },
        },
      });
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-1",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [
              {
                title: "Which environment should I use?",
                options: ["Staging", "Production"],
              },
            ],
          },
        },
      });
      await flushCodexAdapterWork();

      const questionItemId = '["request_user_input_async","async-question-1",0]';
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "question_required",
          requestId: "async-question-1",
          blocking: false,
        }),
      );
      expect(events.some((event) => event.type === "assistant_message")).toBe(false);
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({
        classification: "running",
        pendingQuestions: [expect.objectContaining({ requestId: "async-question-1" })],
      });

      const { parts: _parts, ...session } = codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [],
      });
      const nativeReply = encodeCodexAsyncQuestionReplies([
        {
          questionItemId,
          question: "Which environment should I use?",
          answer: "Staging",
        },
      ]);
      const reply = adapter.replyQuestion({
        ...session,
        requestId: "async-question-1",
        answers: [["Staging"]],
      });
      await flushCodexAdapterWork();

      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "early-native-async-reply",
            content: [{ type: "text", text: nativeReply, text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();

      expect(events.some((event) => event.type === "question_resolved")).toBe(false);
      expect(
        events.some(
          (event) =>
            event.type === "assistant_part" &&
            event.part.kind === "tool" &&
            event.part.tool === "request_user_input" &&
            event.part.status === "completed",
        ),
      ).toBe(false);
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({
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
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({ pendingQuestions: [] });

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
      expect(events).toContainEqual(
        expect.objectContaining({ type: "question_resolved", requestId: "async-question-1" }),
      );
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

      const history = await adapter.loadSessionHistory(
        codexSessionRuntimeRef("thread/start-runtime-live"),
      );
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

      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-accepted",
          completedAtMs: 1_777_766_419_750,
          item: codexUserMessageItemFixture({
            id: "late-native-async-reply",
            content: [{ type: "text", text: nativeReply, text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();
      const echoedHistory = await adapter.loadSessionHistory(
        codexSessionRuntimeRef("thread/start-runtime-live"),
      );
      expect(echoedHistory.filter((message) => message.role === "user")).toEqual(
        history.filter((message) => message.role === "user"),
      );
      expect(events.filter((event) => event.type === "user_message")).toEqual([]);
    } finally {
      unsubscribe();
    }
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
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-live-update-failure",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [{ title: "Which environment should I use?", options: null }],
          },
        },
      });
      await flushCodexAdapterWork();

      const { parts: _parts, ...session } = codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [],
      });
      const error = await adapter
        .replyQuestion({
          ...session,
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
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({ pendingQuestions: [] });
    } finally {
      unsubscribe();
    }
  });

  test("rejects a second background reply while native admission is pending", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-claim",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [{ title: "Which environment should I use?", options: null }],
          },
        },
      });
      await flushCodexAdapterWork();

      const { parts: _parts, ...session } = codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [],
      });
      const reply = {
        ...session,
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
    } finally {
      unsubscribe();
    }
  });

  test("marks pending questions handled on a native ordinary user message", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-other-client",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [{ title: "Which environment should I use?", options: null }],
          },
        },
      });
      await flushCodexAdapterWork();

      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "other-client-message",
            content: [{ type: "text", text: "Use staging", text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "user_message",
          messageId: "other-client-message",
          resolvedQuestionRequestIds: ["async-question-other-client"],
        }),
      );
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({ pendingQuestions: [] });
    } finally {
      unsubscribe();
    }
  });

  test("resolves a question request from an IDE-wrapped live reply", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const mutations: CodexLiveSessionMutation[] = [];
    const { adapter } = createHarness({
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        mutations.push(mutation);
      },
    });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-pair",
            phase: "commentary",
            text: "Choose an environment and region.",
            memoryCitation: null,
            delivery: "async",
            questions: [
              { title: "Which environment?", options: ["Staging", "Production"] },
              { title: "Which region?", options: ["Europe", "US"] },
            ],
          },
        },
      });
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
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "ide-reply",
            content: [
              {
                type: "text",
                text: `# Context from my IDE setup:\n\nWorkspace context.\n\n## My request for Codex:\n${reply}`,
                text_elements: [],
              },
            ],
          }),
        },
      });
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
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "question_resolved",
          requestId: "async-question-pair",
        }),
      );
      expect(events.filter((event) => event.type === "user_message")).toEqual([]);
      expect(mutations).toContainEqual(
        expect.objectContaining({
          snapshots: [expect.objectContaining({ pendingQuestions: [] })],
        }),
      );
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({ pendingQuestions: [] });
    } finally {
      unsubscribe();
    }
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
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-rejected",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [
              {
                title: "Which environment should I use?",
                options: ["Staging", "Production"],
              },
            ],
          },
        },
      });
      await flushCodexAdapterWork();

      const send = answer
        ? (() => {
            const { parts: _parts, ...session } = codexUserMessageInput({
              externalSessionId: "thread/start-runtime-live",
              parts: [],
            });
            return adapter.replyQuestion({
              ...session,
              requestId: "async-question-rejected",
              answers: [["Staging"]],
            });
          })()
        : adapter.sendUserMessage(
            codexUserMessageInput({
              externalSessionId: "thread/start-runtime-live",
              parts: [{ kind: "text", text: "Use the safest option" }],
            }),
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
        emitNotification({
          method: "item/completed",
          params: {
            threadId: "thread/start-runtime-live",
            turnId: "turn-live",
            completedAtMs: 1_777_766_419_700,
            item: codexUserMessageItemFixture({
              id: "early-rejected-native-reply",
              content: [{ type: "text", text: nativeReply, text_elements: [] }],
            }),
          },
        });
        await flushCodexAdapterWork();
        expect(events.some((event) => event.type === "question_resolved")).toBe(false);
        await expect(
          adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
        ).resolves.toMatchObject({
          pendingQuestions: [expect.objectContaining({ requestId: "async-question-rejected" })],
        });
      }
      transport.turnStartDeferred.reject(
        new AgentSessionMessageRefusedError(new Error("turn start rejected")),
      );

      await expect(send).rejects.toThrow("turn start rejected");
      if (answer) {
        const { parts: _parts, ...session } = codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [],
        });
        await expect(
          adapter.replyQuestion({
            ...session,
            requestId: "async-question-rejected",
            answers: [["Staging"]],
          }),
        ).rejects.toThrow("turn start rejected");
      }
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({
        pendingQuestions: [expect.objectContaining({ requestId: "async-question-rejected" })],
      });
      expect(events.some((event) => event.type === "user_message")).toBe(false);
      const history = await adapter.loadSessionHistory(
        codexSessionRuntimeRef("thread/start-runtime-live"),
      );
      expect(history.some((message) => message.role === "user")).toBe(false);
      expect(
        history.some((message) =>
          message.parts.some((part) => part.kind === "tool" && part.status === "completed"),
        ),
      ).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  test("waits for native acceptance when an ordinary send handles a history-only question", async () => {
    const { subscribeEvents } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    try {
      const input = {
        ...codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Use the safest option" }],
        }),
        resolvedQuestionRequestIds: ["history-question"],
      };
      const send = adapter.sendUserMessage(input);
      await flushCodexAdapterWork();
      const transport = transports.get("runtime-live");
      if (!transport) throw new Error("Expected the runtime transport.");
      transport.turnStartDeferred.reject(
        new AgentSessionMessageRefusedError(new Error("turn start rejected")),
      );

      await expect(send).rejects.toThrow("turn start rejected");
    } finally {
      unsubscribe();
    }
  });

  test("suppresses a native user echo that arrives before turn admission", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      const send = adapter.sendUserMessage({
        ...codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Use staging" }],
        }),
        resolvedQuestionRequestIds: ["history-question"],
      });
      await flushCodexAdapterWork();

      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "native-echo",
            content: [{ type: "text", text: "Use staging", text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();
      expect(events.filter((event) => event.type === "user_message")).toEqual([]);

      const transport = transports.get("runtime-live");
      if (!transport) throw new Error("Expected the runtime transport.");
      transport.turnStartDeferred.resolve({
        turn: codexTurnFixture({ id: "turn-accepted", items: [], status: "inProgress" }),
      });
      const accepted = await send;
      await flushCodexAdapterWork();

      expect(events.filter((event) => event.type === "user_message")).toEqual([
        expect.objectContaining({
          messageId: accepted.messageId,
          message: accepted.message,
          resolvedQuestionRequestIds: ["history-question"],
        }),
      ]);
    } finally {
      unsubscribe();
    }
  });

  test("shows a native user message after rejected admission drops its echo reservation", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      const send = adapter.sendUserMessage({
        ...codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Use staging" }],
        }),
        resolvedQuestionRequestIds: ["history-question"],
      });
      await flushCodexAdapterWork();
      const transport = transports.get("runtime-live");
      if (!transport) throw new Error("Expected the runtime transport.");
      transport.turnStartDeferred.reject(
        new AgentSessionMessageRefusedError(new Error("turn start rejected")),
      );
      await expect(send).rejects.toThrow("turn start rejected");

      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "later-native-message",
            content: [{ type: "text", text: "Use staging", text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();

      expect(events.filter((event) => event.type === "user_message")).toEqual([
        expect.objectContaining({ messageId: "later-native-message", message: "Use staging" }),
      ]);
    } finally {
      unsubscribe();
    }
  });

  test("returns an ordinary message only after Codex answers turn/start", async () => {
    const { subscribeEvents } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    let settled = false;

    const send = adapter
      .sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Start now" }],
        }),
      )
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
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      const send = adapter
        .sendUserMessage(
          codexUserMessageInput({
            externalSessionId: "thread/start-runtime-live",
            parts: [{ kind: "text", text: "Use staging" }],
          }),
        )
        .then(
          () => null,
          (error: Error) => error,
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
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "native-echo",
            content: [{ type: "text", text: "Use staging", text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();

      expect(events.filter((event) => event.type === "user_message")).toEqual([
        expect.objectContaining({
          messageId:
            failure instanceof AgentSessionMessageAcceptanceUnknownError ? failure.messageId : null,
          message: "Use staging",
        }),
      ]);

      // The turn still runs, so a new turn waits.
      const nextTurn = await adapter
        .sendUserMessage(
          codexUserMessageInput({
            externalSessionId: "thread/start-runtime-live",
            parts: [{ kind: "text", text: "Next turn" }],
          }),
        )
        .then(
          () => null,
          (error: Error) => error,
        );
      expect(nextTurn).toBeInstanceOf(AgentSessionTurnActiveError);
    } finally {
      unsubscribe();
    }
  });

  test("keeps an early echo as proof of acceptance when turn/start later fails without an answer", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    try {
      const send = adapter.sendUserMessage({
        ...codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Use staging" }],
        }),
        submissionId: "submission-1",
      });
      await flushCodexAdapterWork();
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_700,
          item: codexUserMessageItemFixture({
            id: "native-echo",
            content: [{ type: "text", text: "Use staging", text_elements: [] }],
          }),
        },
      });
      await flushCodexAdapterWork();
      transports.get("runtime-live")?.turnStartDeferred.reject(new Error("Connection closed."));

      const accepted = await send;
      await flushCodexAdapterWork();

      expect(accepted).toMatchObject({ message: "Use staging", submissionId: "submission-1" });
      expect(events.filter((event) => event.type === "user_message")).toEqual([
        expect.objectContaining({ messageId: accepted.messageId, submissionId: "submission-1" }),
      ]);

      // The accepted turn still runs, and the echo named its turn, so a steer targets that turn.
      const steered = await adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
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
    } finally {
      unsubscribe();
    }
  });

  test("binds a new turn only to its own evidence when the previous turn ends during its request", async () => {
    const threadId = "thread/start-runtime-live";
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(codexSessionRuntimeRef(threadId), (event) =>
      events.push(event),
    );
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

    try {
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
    } finally {
      unsubscribe();
    }
  });

  test("ends an interrupted turn with an interrupted outcome", async () => {
    const ref = codexSessionRuntimeRef();
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));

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
    unsubscribe();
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
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    try {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-live",
          completedAtMs: 1_777_766_419_650,
          item: {
            type: "agentMessage",
            id: "async-question-notification",
            phase: "commentary",
            text: "Which environment should I use?",
            memoryCitation: null,
            delivery: "async",
            questions: [
              {
                title: "Which environment should I use?",
                options: ["Staging", "Production"],
              },
            ],
          },
        },
      });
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
    } finally {
      unsubscribe();
    }
  });

  test("skips only questions captured before an ordinary message receives native acceptance", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );
    await flushCodexAdapterWork();

    try {
      const emitQuestion = (id: string) =>
        emitNotification({
          method: "item/completed",
          params: {
            threadId: "thread/start-runtime-live",
            turnId: "turn-live",
            completedAtMs: 1_777_766_419_650,
            item: {
              type: "agentMessage",
              id,
              phase: "commentary",
              text: `Question ${id}`,
              memoryCitation: null,
              delivery: "async",
              questions: [{ title: `Question ${id}`, options: null }],
            },
          },
        });

      emitQuestion("async-question-before-send");
      await flushCodexAdapterWork();

      const send = adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
          parts: [{ kind: "text", text: "Use the safest option" }],
        }),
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
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "user_message",
          resolvedQuestionRequestIds: [capturedQuestionRequestId],
        }),
      );
      await expect(
        adapter.readSessionRuntimeSnapshot(codexSessionRuntimeRef("thread/start-runtime-live")),
      ).resolves.toMatchObject({
        pendingQuestions: [
          expect.objectContaining({ requestId: "async-question-during-admission" }),
        ],
      });
    } finally {
      unsubscribe();
    }
  });

  test.each(["image", "localImage"] as const)(
    "delivers streamed %s user messages with null detail without session errors",
    async (imageType) => {
      const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
      const { adapter } = createHarness({ subscribeEvents });
      await adapter.startSession(codexStartSessionInput());
      const events: AgentEvent[] = [];
      const unsubscribe = await adapter.subscribeEvents(
        codexSessionRuntimeRef("thread/start-runtime-live"),
        (event) => events.push(event),
      );

      try {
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
      } finally {
        unsubscribe();
      }
    },
  );

  test.each(["", "x".repeat(20_000)])(
    "appends command output after an empty or replayed start",
    async (prefix) => {
      const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
      const { adapter } = createHarness({ subscribeEvents });

      await adapter.startSession(codexStartSessionInput());
      const events: AgentEvent[] = [];
      const unsubscribe = await adapter.subscribeEvents(
        codexSessionRuntimeRef("thread/start-runtime-live"),
        (event) => events.push(event),
      );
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
      unsubscribe();
    },
  );

  test("sends the running output that waited for the interval to the host", async () => {
    const ref = codexSessionRuntimeRef("thread/start-runtime-live");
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
    const ref = codexSessionRuntimeRef("thread/start-runtime-live");
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));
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
    unsubscribe();
  });

  test("rejects subagent reference sends before emitting an accepted user message", async () => {
    const { adapter, transports } = createHarness();

    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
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

    expect(events).not.toContainEqual(expect.objectContaining({ type: "user_message" }));
    expect(transports.get("runtime-live")?.calls.some((call) => call.method === "turn/start")).toBe(
      false,
    );
  });

  test("rejects subagent reference sends before initializing a missing local session", async () => {
    const { adapter, transports } = createHarness();

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread/start-runtime-live",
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
      const { adapter, transports } = createHarness(
        {
          subscribeEvents,
          onLiveSessionMutation: (mutation) => mutations.push(mutation),
        },
        { deferTurnStart: true },
      );

      await adapter.startSession(codexStartSessionInput());
      const events: AgentEvent[] = [];
      const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));
      await flushCodexAdapterWork();

      const firstSend = adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: ref.externalSessionId,
          parts: [{ kind: "text", text: "Start now" }],
          model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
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

      await expect(adapter.readSessionRuntimeSnapshot(ref)).resolves.toMatchObject({
        classification: "idle",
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
          model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
        }),
      );

      const runtimeCalls = transports.get("runtime-live")?.calls ?? [];
      expect(runtimeCalls.filter((call) => call.method === "turn/steer")).toEqual([]);
      expect(runtimeCalls.filter((call) => call.method === "turn/start")).toHaveLength(2);
      unsubscribe();
    },
  );

  test("ends a turn whose final answer is blank with an empty final message", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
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
    const { adapter, transports } = createHarness(
      {
        subscribeEvents,
        onLiveSessionMutation: (mutation) => {
          mutations.push(mutation);
        },
      },
      { deferTurnStart: true },
    );

    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );
    await flushCodexAdapterWork();

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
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
    unsubscribe();
  });

  test("late old turn completion does not clear a newer active turn", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const firstTurnStart = Promise.withResolvers<CodexAppServerTurnStartResult>();
    const secondTurnStart = Promise.withResolvers<CodexAppServerTurnStartResult>();
    const pendingTurnStarts = [firstTurnStart, secondTurnStart];
    const calls: CodexJsonRpcRequest[] = [];
    const transport: CodexJsonRpcTransport = {
      request: mock(async (request: CodexJsonRpcRequest) => {
        calls.push(request);
        if (request.method === "initialize") {
          return {};
        }
        if (request.method === "model/list") {
          return {
            data: [
              {
                id: "gpt-5",
                additionalSpeedTiers: [],
                availabilityNux: null,
                model: "gpt-5",
                displayName: "GPT-5",
                description: "GPT-5 model",
                hidden: false,
                supportedReasoningEfforts: [
                  { reasoningEffort: "medium", description: "Balanced reasoning" },
                ],
                defaultReasoningEffort: "medium",
                defaultServiceTier: null,
                inputModalities: ["text"],
                modelSpecialty: null,
                multiAgentVersion: null,
                serviceTiers: [],
                supportsPersonality: true,
                isDefault: true,
                upgrade: null,
                upgradeInfo: null,
              },
            ],
            nextCursor: null,
          };
        }
        if (request.method === "thread/start") {
          return codexThreadStartResultFixture("thread/start-runtime-live");
        }
        if (request.method === "thread/name/set") {
          return {};
        }
        if (request.method === "thread/loaded/list") {
          return { data: ["thread/start-runtime-live"], nextCursor: null };
        }
        if (request.method === "thread/list") {
          return {
            data: [
              codexThreadFixture({
                id: "thread/start-runtime-live",
                createdAt: 1_778_112_000,
                status: { type: "active", activeFlags: [] },
              }),
            ],
            nextCursor: null,
            backwardsCursor: null,
          };
        }
        if (request.method === "thread/read") {
          return {
            thread: codexThreadFixture({
              id: "thread/start-runtime-live",
              createdAt: 1_778_112_000,
              status: { type: "active", activeFlags: [] },
            }),
          };
        }
        if (request.method === "turn/start") {
          const deferred = pendingTurnStarts.shift();
          if (!deferred) {
            throw new Error("Unexpected extra turn/start request.");
          }
          return deferred.promise;
        }
        if (request.method === "turn/steer") {
          return { turnId: "turn-steered" };
        }
        throw new Error(`Unexpected method '${request.method}'.`);
      }),
    };
    const { adapter } = createHarness({
      subscribeEvents,
      transportFactory: () => transport,
    });

    await adapter.startSession(codexStartSessionInput());
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start first turn" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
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
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start replacement turn" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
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

    await expect(
      adapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread/start-runtime-live",
      }),
    ).resolves.toMatchObject({ classification: "running" });

    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Steer replacement turn" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
        delivery: "steer",
      }),
    );

    secondTurnStart.resolve({
      turn: codexTurnFixture({ id: "turn-new", items: [], status: "inProgress" }),
    });
    await secondSend;

    expect(calls.filter((call) => call.method === "turn/start")).toHaveLength(2);
    expect(calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Steer replacement turn" }], []),
        expectedTurnId: "turn-new",
      },
    });
    unsubscribe();
  });

  test("does not settle the active turn from idle status before the turn id is bound", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });

    await adapter.startSession(codexStartSessionInput());
    const unsubscribe = await observeSessionState(adapter, "thread/start-runtime-live");

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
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

    // The composer selected another model for later messages. The steer joins the running turn.
    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Keep steering" }],
        model: { providerId: "openai", modelId: "gpt-5-mini", variant: "high" },
        delivery: "steer",
      }),
    );

    expect(steered.model).toMatchObject({ modelId: "gpt-5", variant: "medium" });
    const runtimeCalls = transports.get("runtime-live")?.calls ?? [];
    expect(runtimeCalls.filter((call) => call.method === "turn/start")).toHaveLength(1);
    expect(runtimeCalls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Keep steering" }], []),
        expectedTurnId: "turn-live",
      },
    });
    unsubscribe();
  });

  test("emits accepted queued Codex user messages into the runtime transcript stream", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    const firstSend = adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    );
    await flushCodexAdapterWork();
    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-active", items: [], status: "inProgress" }),
    });
    await firstSend;
    await flushCodexAdapterWork();

    const steered = await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Also inspect failing tests" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
        delivery: "steer",
      }),
    );

    const userMessages = events.filter(
      (event): event is { type: "user_message"; message: string } => event.type === "user_message",
    );
    expect(userMessages.map((event) => event.message)).toEqual([
      "Start now",
      "Also inspect failing tests",
    ]);
    expect(transports.get("runtime-live")?.calls).toContainEqual({
      method: "turn/steer",
      params: {
        threadId: "thread/start-runtime-live",
        clientUserMessageId: steered.messageId,
        input: toCodexTurnInputList([{ kind: "text", text: "Also inspect failing tests" }], []),
        expectedTurnId: "turn-active",
      },
    });

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-active",
          item: {
            id: "codex-user-queued-confirmed",
            type: "userMessage",
            content: [{ type: "text", text: "Also inspect failing tests" }],
          },
        },
      },
    });
    await flushCodexAdapterWork();
    const userMessagesAfterNativeEcho = events.filter(
      (event): event is { type: "user_message"; message: string } => event.type === "user_message",
    );
    expect(userMessagesAfterNativeEcho.map((event) => event.message)).toEqual([
      "Start now",
      "Also inspect failing tests",
    ]);
    unsubscribe();
  });

  test("does not duplicate streamed user message completions after synthetic echo", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Hello streamed Codex" }],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-1",
          item: {
            id: "codex-user-confirmed",
            type: "userMessage",
            content: [{ type: "text", text: "Hello   streamed\nCodex" }],
          },
        },
      },
    });
    await flushCodexAdapterWork();

    const userMessages = events.filter((event) => event.type === "user_message");
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toEqual(expect.objectContaining({ message: "Hello streamed Codex" }));
    expect(userMessages).not.toContainEqual(
      expect.objectContaining({ messageId: "codex-user-confirmed" }),
    );
    unsubscribe();
  });

  test("does not duplicate structured streamed user message completions after synthetic echo", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [
          { kind: "text", text: "Inspect" },
          {
            kind: "file_reference",
            file: { id: "file-1", path: "/repo/src/app.ts", name: "app.ts", kind: "code" },
          },
        ],
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-1",
          item: {
            id: "codex-structured-user-confirmed",
            type: "userMessage",
            content: [
              { type: "text", text: "Inspect" },
              { type: "mention", name: "app.ts", path: "/repo/src/app.ts" },
            ],
          },
        },
      },
    });
    await flushCodexAdapterWork();

    const userMessages = events.filter((event) => event.type === "user_message");
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toEqual(
      expect.objectContaining({
        parts: expect.arrayContaining([
          expect.objectContaining({
            kind: "file_reference",
            file: expect.objectContaining({ name: "app.ts" }),
          }),
        ]),
      }),
    );
    expect(userMessages).not.toContainEqual(
      expect.objectContaining({ messageId: "codex-structured-user-confirmed" }),
    );
    unsubscribe();
  });

  test("does not duplicate streamed skill reference user message completions after synthetic echo", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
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
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-1",
          item: {
            id: "codex-skill-user-confirmed",
            type: "userMessage",
            content: [
              { type: "text", text: "Tell me the purpose of " },
              { type: "text", text: "$address-pr-comments" },
              {
                type: "skill",
                name: "address-pr-comments",
                path: "/skills/address-pr-comments/SKILL.md",
              },
            ],
          },
        },
      },
    });
    await Promise.resolve();

    const userMessages = events.filter((event) => event.type === "user_message");
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toEqual(
      expect.objectContaining({
        message: "Tell me the purpose of $address-pr-comments",
        parts: expect.arrayContaining([
          expect.objectContaining({
            kind: "skill_mention",
            skill: expect.objectContaining({ name: "address-pr-comments" }),
          }),
        ]),
      }),
    );
    expect(userMessages).not.toContainEqual(
      expect.objectContaining({ messageId: "codex-skill-user-confirmed" }),
    );
    unsubscribe();
  });

  test("emits sent image attachments with staged paths", async () => {
    const subscribeEvents = mock(() => () => {});
    const { adapter } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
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
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "user_message",
        parts: expect.arrayContaining([
          expect.objectContaining({
            kind: "attachment",
            attachment: expect.objectContaining({
              kind: "image",
              name: "Screenshot 2026-05-20 at 21.01.45.png",
              path: "/tmp/openducktor-local-attachments/staged-screenshot.png",
            }),
          }),
        ]),
      }),
    );
    unsubscribe();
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
        startedItemTimestampsByRuntimeId: Map<string, Map<string, Map<string, number>>>;
      };
    } = adapter;

    await observeSessionState(adapter, parentThreadId);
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
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.get(childThreadId),
    ).toEqual(new Map([[itemId, 1_783_196_401_000]]));
    expect(
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.get(grandchildThreadId),
    ).toEqual(new Map([[grandchildItemId, 1_783_196_401_500]]));

    await adapter.releaseSession(codexSessionRuntimeRef(parentThreadId));

    expect(
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.has(childThreadId) ?? false,
    ).toBe(false);
    expect(
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.has(grandchildThreadId) ?? false,
    ).toBe(false);
    expect(internals.subagents.routeForChild(childThreadId, "runtime-live")).toBeNull();

    await observeSessionState(adapter, parentThreadId);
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
        startedItemTimestampsByRuntimeId: Map<string, Map<string, Map<string, number>>>;
      };
    } = adapter;

    await observeSessionState(adapter, parentThreadId);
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
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.get(childThreadId),
    ).toEqual(new Map([["retained-child-item", 1_783_196_403_000]]));
    expect(
      internals.runtimeEvents.startedItemTimestampsByRuntimeId
        .get("runtime-live")
        ?.get(grandchildThreadId),
    ).toEqual(new Map([["owned-grandchild-item", 1_783_196_404_000]]));

    await adapter.releaseSession(codexSessionRuntimeRef(childThreadId));

    expect(internals.runtimeEvents.startedItemTimestampsByRuntimeId.has("runtime-live")).toBe(
      false,
    );
  });

  test("does not retain streamed events for a late renderer subscription", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });

    const unsubscribeExistingSessionListener = await observeSessionState(adapter, "thread-saved");
    unsubscribeExistingSessionListener();

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/agentMessage/delta",
        params: {
          threadId: "thread-saved",
          turnId: "turn-live",
          itemId: "agent-live",
          delta: "buffered text",
        },
      },
    });
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/started",
        params: {
          threadId: "thread-saved",
          turnId: "turn-live",
          startedAtMs: 1_777_766_440_000,
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
      },
    });
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread-saved",
          turnId: "turn-live",
          completedAtMs: 1_777_766_441_000,
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
      },
    });
    await flushCodexAdapterWork();

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread-saved"),
      (event) => events.push(event),
    );

    expect(events).toEqual([]);
    unsubscribe();
  });

  test("routes live context compaction lifecycle items", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });
    const events: AgentEvent[] = [];

    await observeSessionState(adapter, "thread-saved");
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread-saved"),
      (event) => events.push(event),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/started",
        params: {
          threadId: "thread-saved",
          turnId: "turn-live",
          startedAtMs: 1_777_766_450_000,
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
      },
    });
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "notification",
      receivedAt: new Date().toISOString(),
      message: {
        method: "item/completed",
        params: {
          threadId: "thread-saved",
          turnId: "turn-live",
          completedAtMs: 1_777_766_451_000,
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
      },
    });
    await flushCodexAdapterWork();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session_compaction_started",
        externalSessionId: "thread-saved",
        timestamp: expect.any(String),
        messageId: "compact-live",
        message: "Session compaction started.",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session_compacted",
        externalSessionId: "thread-saved",
        timestamp: expect.any(String),
        messageId: "compact-live",
        message: "Session compacted.",
      }),
    );
    unsubscribe();
  });

  test("terminalizes orphaned spawns only at turn lifecycle boundaries", async () => {
    const streamListeners: Array<(event: CodexAppServerStreamEvent) => void> = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push(listener);
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });
    const events: AgentEvent[] = [];

    const setupUnsubscribe = await observeSessionState(adapter, "thread-saved");
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread-saved"),
      (event) => events.push(event),
    );

    try {
      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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

      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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

      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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

      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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
        },
      });
      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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

      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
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
        },
      });
      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        receivedAt: new Date().toISOString(),
        message: {
          method: "thread/status/changed",
          params: {
            threadId: "thread-saved",
            status: { type: "idle" },
          },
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
    } finally {
      unsubscribe();
      setupUnsubscribe();
    }
  });
});
