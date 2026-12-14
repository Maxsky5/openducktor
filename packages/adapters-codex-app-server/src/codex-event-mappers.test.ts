import { describe, expect, test } from "bun:test";
import { codexAppServerRuntimeNotificationSchema } from "@openducktor/contracts";
import { projectCodexCanonicalEvents } from "./codex-canonical-projector";
import { createCodexEventMapperPipeline } from "./codex-event-mapper-pipeline";
import { projectCodexCanonicalEventsToHistory } from "./codex-history-projector";
import { CodexSubagentLinkState } from "./codex-subagent-link-state";
import { toCodexTurnInputList } from "./codex-user-inputs";
import { createCodexEventMappers, todoMapper } from "./event-mappers";

const TODO_PAYLOAD = {
  explanation: "Tracking work",
  plan: [
    { id: "1", step: "Inspect", status: "completed" },
    { id: "2", step: "Refactor", status: "in_progress" },
  ],
};

const TODO_DISPLAY_INPUT = {
  explanation: "Tracking work",
  todos: [
    { step: "Inspect", status: "completed" },
    { step: "Refactor", status: "in_progress" },
  ],
};

const projectedTool = (events: ReturnType<typeof projectCodexCanonicalEvents>) =>
  events.find((event) => event.type === "assistant_part" && event.part.kind === "tool");

const projectedTodos = (events: ReturnType<typeof projectCodexCanonicalEvents>) =>
  events.find((event) => event.type === "session_todos_updated");

const projectedSubagents = (events: ReturnType<typeof projectCodexCanonicalEvents>) =>
  events
    .filter((event) => event.type === "assistant_part" && event.part.kind === "subagent")
    .map((event) => {
      if (event.type !== "assistant_part" || event.part.kind !== "subagent") {
        throw new Error("Expected subagent part event");
      }
      return event.part;
    });

describe("Codex event mapper pipeline", () => {
  test("returns an unhandled result for an unmapped history item", () => {
    const pipeline = createCodexEventMapperPipeline();
    const result = pipeline.runThreadItemResult(
      {
        index: 0,
        item: { type: "enteredReviewMode", id: "review-1", review: "Checking branch" },
      },
      { source: "thread_read", threadId: "thread-1" },
    );

    expect(result).toEqual({ events: [], handled: false });
  });

  test("maps imageView items into read tool parts with live and history parity", () => {
    const pipeline = createCodexEventMapperPipeline();
    const item = { type: "imageView" as const, id: "image-1", path: "/repo/screens/hero.png" };

    const started = pipeline.runLiveResult(
      { kind: "item_started", item },
      { source: "live", threadId: "thread-1", turnId: "turn-1" },
    );
    expect(started.handled).toBe(true);
    expect(started.events).toEqual([
      {
        kind: "stream_part",
        source: "live",
        mapper: "image_view",
        threadId: "thread-1",
        turnId: "turn-1",
        part: {
          kind: "tool",
          messageId: "image-1",
          partId: "image-1",
          callId: "image-1",
          tool: "view_image",
          toolType: "read",
          title: "View image",
          displayLabel: "read",
          preview: "/repo/screens/hero.png",
          status: "running",
          input: { path: "/repo/screens/hero.png" },
          metadata: { rawToolName: "view_image" },
        },
      },
    ]);

    const completed = pipeline.runLiveResult(
      { kind: "item_completed", item },
      { source: "live", threadId: "thread-1", turnId: "turn-1" },
    );
    const history = pipeline.runThreadItemResult(
      { index: 0, item },
      { source: "thread_read", threadId: "thread-1", turnId: "turn-1" },
    );
    expect(completed.handled).toBe(true);
    expect(history.handled).toBe(true);
    expect(
      history.events.map((event) => (event.kind === "stream_part" ? event.part : null)),
    ).toEqual(completed.events.map((event) => (event.kind === "stream_part" ? event.part : null)));
    expect(history.events[0]).toMatchObject({
      kind: "stream_part",
      part: {
        kind: "tool",
        tool: "view_image",
        toolType: "read",
        displayLabel: "read",
        status: "completed",
        input: { path: "/repo/screens/hero.png" },
      },
    });
  });

  test("projects asynchronous questions with live and history parity", () => {
    const item = {
      type: "agentMessage" as const,
      id: "question-message-1",
      text: "Which environment should I use?",
      phase: "commentary" as const,
      memoryCitation: null,
      delivery: "async" as const,
      questions: [
        {
          title: "Which environment should I use?",
          options: ["Staging", "Production"],
        },
      ],
    };
    const livePipeline = createCodexEventMapperPipeline();
    const historyPipeline = createCodexEventMapperPipeline();
    const live = projectCodexCanonicalEvents(
      livePipeline.runLive(
        { kind: "item_completed", item },
        {
          source: "live",
          threadId: "thread-1",
          turnId: "turn-1",
          timestamp: "2026-09-19T10:00:00.000Z",
        },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      historyPipeline.runThreadItem(
        { item, index: 0, timestamp: "2026-09-19T10:00:00.000Z" },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    const expectedQuestionRequest = {
      requestId: "question-message-1",
      blocking: false,
      questions: [
        {
          header: "",
          question: "Which environment should I use?",
          options: [
            { label: "Staging", description: "" },
            { label: "Production", description: "" },
          ],
        },
      ],
    };
    expect(live).toEqual([
      expect.objectContaining({
        type: "assistant_message",
        messageId: "question-message-1",
        questionRequest: expectedQuestionRequest,
      }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        role: "assistant",
        messageId: "question-message-1",
        questionRequest: expectedQuestionRequest,
      }),
    ]);
  });

  test("projects current nullable agent messages with live and history parity", () => {
    const item = {
      type: "agentMessage" as const,
      id: "message-1",
      text: "Work continues",
      phase: "commentary" as const,
      memoryCitation: null,
      delivery: null,
      questions: null,
    };
    const live = projectCodexCanonicalEvents(
      createCodexEventMapperPipeline().runLive(
        { kind: "item_completed", item },
        { source: "live", threadId: "thread-1", turnId: "turn-1" },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      createCodexEventMapperPipeline().runThreadItem(
        { item, index: 0 },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    expect(live).toEqual([
      expect.objectContaining({ type: "assistant_message", message: "Work continues" }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({ role: "assistant", text: "Work continues" }),
    ]);
  });

  test("projects async assistant messages without questions as normal messages", () => {
    const item = {
      type: "agentMessage" as const,
      id: "async-message-1",
      text: "I am still working on this.",
      phase: "commentary" as const,
      memoryCitation: null,
      delivery: "async" as const,
      questions: null,
    };
    const live = projectCodexCanonicalEvents(
      createCodexEventMapperPipeline().runLive(
        { kind: "item_completed", item },
        { source: "live", threadId: "thread-1", turnId: "turn-1" },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      createCodexEventMapperPipeline().runThreadItem(
        { item, index: 0 },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    expect(live).toEqual([
      expect.objectContaining({
        type: "assistant_message",
        message: "I am still working on this.",
      }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({ role: "assistant", text: "I am still working on this." }),
    ]);
    expect(live[0]).not.toHaveProperty("questionRequest");
    expect(history[0]).not.toHaveProperty("questionRequest");
  });

  test("keeps malformed async questions visible with an actionable error", () => {
    const item = {
      type: "agentMessage" as const,
      id: "question-message-invalid",
      text: "",
      phase: "commentary" as const,
      memoryCitation: null,
      delivery: "async" as const,
      questions: [],
    };
    const live = projectCodexCanonicalEvents(
      createCodexEventMapperPipeline().runLive(
        { kind: "item_completed", item },
        { source: "live", threadId: "thread-1", turnId: "turn-1" },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      createCodexEventMapperPipeline().runThreadItem(
        { item, index: 0 },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    const error =
      "OpenDucktor could not open this structured question. Answer through the main chat composer.";
    expect(live).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "text",
          messageId: "question-message-invalid",
          text: error,
        }),
      }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        role: "assistant",
        messageId: "question-message-invalid",
        parts: [expect.objectContaining({ kind: "text", text: error })],
      }),
    ]);
  });

  test("projects contextual question replies as completed question tools", () => {
    const pipeline = createCodexEventMapperPipeline();
    const result = projectCodexCanonicalEventsToHistory(
      pipeline.runThreadItem(
        {
          index: 0,
          item: {
            type: "userMessage",
            id: "reply-1",
            content: [
              {
                type: "text",
                text: '<send_user_message_question_reply>{"answer":"Staging","question":"Which environment?","questionItemId":"[\\"request_user_input_async\\",\\"question-1\\",0]"}</send_user_message_question_reply>',
                text_elements: [],
              },
            ],
          },
        },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    expect(result).toEqual([
      expect.objectContaining({
        role: "user",
        text: "",
        resolvedQuestionRequestIds: ["question-1"],
      }),
      expect.objectContaining({
        role: "assistant",
        text: "",
        parts: [
          expect.objectContaining({
            kind: "tool",
            tool: "request_user_input",
            toolType: "question",
            status: "completed",
            metadata: expect.objectContaining({
              requestId: "question-1",
              questions: [
                expect.objectContaining({
                  question: "Which environment?",
                }),
              ],
              answers: expect.objectContaining({
                '["request_user_input_async","question-1",0]': { answers: ["Staging"] },
              }),
            }),
          }),
        ],
      }),
    ]);
  });

  test("projects captured async question skip IDs from Codex history", () => {
    const requestIds = ["question-message"];
    const item = {
      type: "userMessage" as const,
      id: "ordinary-message",
      clientId: null,
      content: toCodexTurnInputList([{ kind: "text", text: "Continue" }], requestIds),
    };
    const pipeline = createCodexEventMapperPipeline();
    const live = projectCodexCanonicalEvents(
      pipeline.runLive(
        { kind: "item_completed", item },
        { source: "live", threadId: "thread-1", turnId: "turn-1" },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      pipeline.runThreadItem({ item, index: 0 }, { source: "thread_read", threadId: "thread-1" }),
    );

    expect(live).toEqual([
      expect.objectContaining({
        type: "user_message",
        message: "Continue",
        resolvedQuestionRequestIds: requestIds,
      }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        role: "user",
        text: "Continue",
        resolvedQuestionRequestIds: requestIds,
      }),
    ]);
  });

  test("projects an IDE-wrapped reply with live and history parity", () => {
    const firstQuestionId = '["request_user_input_async","question-message",0]';
    const reply = `<send_user_message_question_reply>${JSON.stringify({
      questionItemId: firstQuestionId,
      question: "Which environment?",
      answer: "Staging",
    })}</send_user_message_question_reply>`;
    const item = {
      type: "userMessage" as const,
      id: "reply-wrapped",
      content: [
        { type: "skill" as const, name: "review", path: "/skills/review" },
        {
          type: "text" as const,
          text: `# Context from my IDE setup:\n\nThe second question remains pending.\n\n## My request for Codex:\n${reply}`,
          text_elements: [],
        },
        { type: "mention" as const, name: "config.ts", path: "/repo/config.ts" },
      ],
    };
    const live = projectCodexCanonicalEvents(
      createCodexEventMapperPipeline().runLive(
        { kind: "item_completed", item },
        { source: "live", threadId: "thread-1", turnId: "turn-1" },
      ),
    );
    const history = projectCodexCanonicalEventsToHistory(
      createCodexEventMapperPipeline().runThreadItem(
        { item, index: 0 },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );
    expect(live).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "tool",
          tool: "request_user_input",
          toolType: "question",
          status: "completed",
        }),
      }),
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        role: "user",
        text: "",
        resolvedQuestionRequestIds: ["question-message"],
      }),
      expect.objectContaining({
        role: "assistant",
        parts: [
          expect.objectContaining({
            kind: "tool",
            tool: "request_user_input",
            toolType: "question",
            status: "completed",
          }),
        ],
      }),
    ]);
  });
});

describe("Codex todo event mapper", () => {
  test("keeps live and thread-read todo updates in canonical parity", () => {
    const live = projectCodexCanonicalEvents(
      todoMapper.fromLivePlanUpdated(TODO_PAYLOAD, {
        source: "live",
        threadId: "thread-1",
        turnId: "turn-1",
        timestamp: "2026-05-09T00:00:00.000Z",
      }).events,
    );

    const threadRead = projectCodexCanonicalEvents(
      todoMapper.fromThreadItemObject(
        {
          type: "dynamicToolCall",
          id: "call-1",
          namespace: "functions",
          tool: "update_plan",
          arguments: TODO_PAYLOAD,
          status: "completed",
        },
        { source: "thread_read", threadId: "thread-1" },
      ).events,
    );

    for (const events of [live, threadRead]) {
      expect(projectedTool(events)).toEqual(
        expect.objectContaining({
          type: "assistant_part",
          part: expect.objectContaining({
            kind: "tool",
            tool: "update_plan",
            toolType: "todo",
            displayLabel: "todo",
            status: "completed",
            input: TODO_DISPLAY_INPUT,
            output: "Plan updated",
          }),
        }),
      );
      expect(projectedTodos(events)).toEqual(
        expect.objectContaining({
          type: "session_todos_updated",
          todos: [
            expect.objectContaining({ id: "1", content: "Inspect", status: "completed" }),
            expect.objectContaining({ id: "2", content: "Refactor", status: "in_progress" }),
          ],
        }),
      );
    }
  });

  test("gives each live todo update a distinct tool call identity", () => {
    const pipeline = createCodexEventMapperPipeline();
    const first = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "notification",
          notification: {
            method: "turn/plan/updated",
            params: TODO_PAYLOAD,
          },
        },
        {
          source: "live",
          threadId: "thread-1",
          turnId: "turn-1",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    );
    const second = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "notification",
          notification: {
            method: "turn/plan/updated",
            params: {
              explanation: "Tracking work",
              plan: [
                { id: "1", step: "Inspect", status: "completed" },
                { id: "2", step: "Refactor", status: "completed" },
              ],
            },
          },
        },
        {
          source: "live",
          threadId: "thread-1",
          turnId: "turn-1",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    );

    const firstTool = projectedTool(first);
    const secondTool = projectedTool(second);
    if (firstTool?.type !== "assistant_part" || firstTool.part.kind !== "tool") {
      throw new Error("Expected first todo tool event");
    }
    if (secondTool?.type !== "assistant_part" || secondTool.part.kind !== "tool") {
      throw new Error("Expected second todo tool event");
    }

    expect(firstTool.part.partId).toBe("turn-1-update-plan-1");
    expect(firstTool.part.callId).toBe("turn-1-update-plan-1");
    expect(secondTool.part.partId).toBe("turn-1-update-plan-2");
    expect(secondTool.part.callId).toBe("turn-1-update-plan-2");
  });

  test("does not map thread-read todo updates with content item errors", () => {
    const result = todoMapper.fromThreadItemObject(
      {
        type: "dynamicToolCall",
        id: "call-1",
        namespace: "functions",
        tool: "update_plan",
        arguments: TODO_PAYLOAD,
        status: "completed",
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              ok: false,
              error: { message: "Plan update failed" },
            }),
          },
        ],
      },
      { source: "thread_read", threadId: "thread-1" },
    );

    expect(result.handled).toBe(false);
    expect(result.events).toEqual([]);
  });
});

describe("Codex delta event mapper", () => {
  test("preserves leading and whitespace-only assistant delta content", () => {
    const pipeline = createCodexEventMapperPipeline();
    const projectDelta = (delta: string) =>
      projectCodexCanonicalEvents(
        pipeline.runLive(
          {
            kind: "notification",
            notification: {
              method: "item/agentMessage/delta",
              params: {
                threadId: "thread-1",
                turnId: "turn-1",
                itemId: "message-1",
                delta,
              },
            },
          },
          { source: "live", threadId: "thread-1", turnId: "turn-1" },
        ),
      );

    expect(projectDelta(" rejected")).toEqual([
      expect.objectContaining({
        type: "assistant_delta",
        messageId: "message-1",
        delta: " rejected",
      }),
    ]);
    expect(projectDelta(" ")).toEqual([
      expect.objectContaining({
        type: "assistant_delta",
        messageId: "message-1",
        delta: " ",
      }),
    ]);
  });
});

describe("Codex subagent event mapper", () => {
  test("merges live spawn begin and completed events into one linked subagent row", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      turnId: "turn-1",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    const started = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_started",
          item: {
            type: "collabAgentToolCall",
            id: "spawn-1",
            tool: "spawnAgent",
            status: "inProgress",
            senderThreadId: "parent-thread",
            receiverThreadIds: [],
            prompt: "Review the adapter",
            agentsStates: {},
          },
        },
        ctx,
      ),
    );
    const completed = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "spawn-1",
            tool: "spawnAgent",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            prompt: "Review the adapter",
            agentsStates: {
              "child-thread": { status: "running", message: null },
            },
          },
        },
        ctx,
      ),
    );

    const [startedPart] = projectedSubagents(started);
    const [completedPart] = projectedSubagents(completed);
    expect(startedPart).toMatchObject({
      kind: "subagent",
      correlationKey: "codex-subagent:parent-thread:spawn-1",
      status: "running",
      prompt: "Review the adapter",
      description: "Review the adapter",
    });
    expect(startedPart?.externalSessionId).toBeUndefined();
    expect(completedPart).toMatchObject({
      kind: "subagent",
      correlationKey: startedPart?.correlationKey,
      status: "running",
      externalSessionId: "child-thread",
      description: "Review the adapter",
    });
    expect(completedPart?.executionMode).toBeUndefined();
  });

  test("keeps subagent description short and tied to the creation prompt", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    const prompt =
      "Read the file `~/maxsky5.omp.json` and report back the file contents or, if it is large, a concise summary of the key fields. This is read-only.";
    const fullResponse =
      "`/Users/maxsky5/maxsky5.omp.json` exists and is a Oh My Posh theme config.\n\nKey fields:\n- `$schema`: https://example.test/schema.json\n- `version`: 4";

    pipeline.runLive(
      {
        kind: "item_started",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-1",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "parent-thread",
          receiverThreadIds: [],
          prompt,
          agentsStates: {},
        },
      },
      ctx,
    );
    const completed = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "spawn-1",
            tool: "spawnAgent",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            prompt,
            agentsStates: {
              "child-thread": { status: "completed", message: fullResponse },
            },
          },
        },
        ctx,
      ),
    );

    const [completedPart] = projectedSubagents(completed);
    expect(completedPart).toMatchObject({
      status: "completed",
      prompt,
      externalSessionId: "child-thread",
    });
    expect(completedPart?.description).toBeDefined();
    expect(completedPart?.description?.length ?? 0).toBeLessThanOrEqual(140);
    expect(completedPart?.description?.startsWith("Read the file")).toBe(true);
    expect(completedPart?.description).not.toContain("Key fields");
    expect(completedPart?.responsePreview).toStartWith("`/Users/maxsky5/maxsky5.omp.json` exists");
  });

  test("marks failed provisional spawn rows as error without losing creation description", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    pipeline.runLive(
      {
        kind: "item_started",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-1",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "parent-thread",
          receiverThreadIds: [],
          prompt: "Inspect config safely",
          agentsStates: {},
        },
      },
      ctx,
    );

    const failed = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "spawn-1",
            tool: "spawnAgent",
            status: "failed",
            senderThreadId: "parent-thread",
            receiverThreadIds: [],
            prompt: "Inspect config safely",
            agentsStates: {},
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(failed)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:spawn-1",
        status: "error",
        description: "Inspect config safely",
        error: "Codex spawnAgent subagent call failed.",
      }),
    ]);
  });

  test("maps per-child agent states before aggregate collab status", () => {
    const pipeline = createCodexEventMapperPipeline();
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "wait-1",
            tool: "wait",
            status: "failed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-ok", "child-failed"],
            prompt: null,
            agentsStates: {
              "child-ok": { status: "completed", message: "Checks passed" },
              "child-failed": { status: "errored", message: "Tests failed" },
            },
          },
        },
        {
          source: "live",
          threadId: "parent-thread",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    );

    expect(projectedSubagents(events)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:child-ok",
        status: "completed",
        responsePreview: "Checks passed",
        externalSessionId: "child-ok",
      }),
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:child-failed",
        status: "error",
        error: "Tests failed",
        externalSessionId: "child-failed",
      }),
    ]);
  });

  test("leaves receiverless wait collab items to the generic collab mapper", () => {
    const pipeline = createCodexEventMapperPipeline();
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_started",
          item: {
            type: "collabAgentToolCall",
            id: "wait-any",
            tool: "wait",
            status: "inProgress",
            senderThreadId: "parent-thread",
            receiverThreadIds: [],
            prompt: null,
            agentsStates: {},
          },
        },
        {
          source: "live",
          threadId: "parent-thread",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    );

    expect(projectedSubagents(events)).toEqual([]);
    expect(projectedTool(events)).toEqual(
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "tool",
          tool: "collab.wait",
          status: "running",
        }),
      }),
    );
  });

  test("keeps interrupted Codex subagents resumable", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    const interruptedEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "wait-1",
            tool: "wait",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            prompt: null,
            agentsStates: {
              "child-thread": { status: "interrupted", message: "Paused for input" },
            },
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(interruptedEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:child-thread",
        status: "running",
        externalSessionId: "child-thread",
      }),
    ]);
    expect(projectedSubagents(interruptedEvents)[0]?.description).toBeUndefined();
    expect(projectedSubagents(interruptedEvents)[0]?.responsePreview).toBeUndefined();

    const resumedEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "resume-1",
            tool: "resumeAgent",
            status: "completed",
            startedAtMs: 1_778_284_801_000,
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            prompt: null,
            agentsStates: {
              "child-thread": { status: "running", message: null },
            },
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(resumedEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:child-thread",
        status: "running",
        externalSessionId: "child-thread",
        startedAtMs: 1_778_284_801_000,
      }),
    ]);
  });

  test.each([
    { startedAtMs: 1_000, expectedStatus: "completed" },
    { startedAtMs: 3_000, expectedStatus: "running" },
  ])("applies V2 completion only to the current run: %j", ({ startedAtMs, expectedStatus }) => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "running",
      startedAtMs,
    });
    const notification = codexAppServerRuntimeNotificationSchema.parse({
      method: "item/completed",
      params: {
        threadId: "parent-thread",
        turnId: "parent-turn",
        completedAtMs: 2_000,
        item: {
          type: "subAgentActivity",
          id: "child-completed",
          agentThreadId: "child-thread",
          agentPath: "/root/child",
          kind: "completed",
        },
      },
    });
    if (notification.method !== "item/completed") {
      throw new Error("Expected item/completed notification");
    }
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: { ...notification.params.item, completedAtMs: notification.params.completedAtMs },
        },
        { source: "live", threadId: "parent-thread", turnId: "parent-turn" },
      ),
    );

    expect(projectedSubagents(events)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:child-thread",
        status: expectedStatus,
        startedAtMs,
      }),
    ]);
  });

  test("does not restart a completed V2 subagent for generic interacted activity", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "completed",
    });
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-07-10T12:00:00.000Z",
    };
    const activity = (id: string, kind: "started" | "interacted") => ({
      type: "subAgentActivity",
      id,
      agentThreadId: "child-thread",
      agentPath: "/root/child",
      kind,
    });

    const interacted = projectCodexCanonicalEvents(
      pipeline.runLive({ kind: "item_completed", item: activity("message-1", "interacted") }, ctx),
    );

    expect(projectedSubagents(interacted)[0]).toMatchObject({ status: "completed" });
  });

  test("creates nested routes from live activity emitted by each owning thread", () => {
    const subagents = new CodexSubagentLinkState();
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    const activity = (id: string, agentThreadId: string) => ({
      type: "subAgentActivity",
      id,
      agentThreadId,
      kind: "started",
    });

    pipeline.runLive(
      { kind: "item_completed", item: activity("root-started-child", "child-thread") },
      { source: "live", runtimeId: "runtime-1", threadId: "root-thread" },
    );
    pipeline.runLive(
      { kind: "item_completed", item: activity("child-started-grandchild", "grandchild-thread") },
      { source: "live", runtimeId: "runtime-1", threadId: "child-thread" },
    );

    expect(subagents.routeForChild("child-thread", "runtime-1")).toMatchObject({
      parentExternalSessionId: "root-thread",
      childExternalSessionId: "child-thread",
    });
    expect(subagents.routeForChild("grandchild-thread", "runtime-1")).toMatchObject({
      parentExternalSessionId: "child-thread",
      childExternalSessionId: "grandchild-thread",
    });
  });

  test("does not create routes from unlinked live interacted or interrupted activity", () => {
    const subagents = new CodexSubagentLinkState();
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    const activity = (id: string, kind: "interacted" | "interrupted") => ({
      type: "subAgentActivity",
      id,
      agentThreadId: "child-thread",
      kind,
    });

    expect(
      pipeline.runLiveResult(
        { kind: "item_completed", item: activity("unlinked-interacted", "interacted") },
        { source: "live", threadId: "root-thread" },
      ),
    ).toEqual({ handled: true, events: [] });
    expect(
      pipeline.runLiveResult(
        { kind: "item_completed", item: activity("unlinked-interrupted", "interrupted") },
        { source: "live", threadId: "root-thread" },
      ),
    ).toEqual({ handled: true, events: [] });
    expect(subagents.routeForChild("child-thread")).toBeNull();
  });

  test("fails fast for self and conflicting live activity parents", () => {
    const selfPipeline = createCodexEventMapperPipeline(
      createCodexEventMappers(new CodexSubagentLinkState()),
    );
    const selfActivity = {
      type: "subAgentActivity",
      id: "self-started",
      agentThreadId: "root-thread",
      kind: "started",
    };

    expect(() =>
      selfPipeline.runLive(
        { kind: "item_completed", item: selfActivity },
        { source: "live", threadId: "root-thread" },
      ),
    ).toThrow("parent thread matches child thread");

    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      parentThreadId: "root-thread",
      childThreadId: "child-thread",
      itemId: "root-started-child",
      status: "running",
    });
    const conflictPipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));

    expect(() =>
      conflictPipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "subAgentActivity",
            id: "other-started-child",
            agentThreadId: "child-thread",
            kind: "started",
          },
        },
        { source: "live", threadId: "other-root-thread" },
      ),
    ).toThrow("already linked to parent");
  });

  test("updates a known child only from its authoritative parent transcript", () => {
    const subagents = new CodexSubagentLinkState();
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    subagents.recordThread({
      id: "child-thread",
      cwd: "/repo",
      startedAt: "2026-07-22T00:00:00.000Z",
      updatedAtMs: Date.parse("2026-07-22T00:00:00.000Z"),
      title: "Child",
      parentThreadId: "root-thread",
      status: { classification: "running" },
      agentNickname: null,
      agentRole: null,
      subAgentSource: null,
    });

    const result = pipeline.runThreadItemResult(
      {
        index: 4,
        timestamp: "2026-07-22T00:00:00.000Z",
        item: {
          type: "subAgentActivity",
          id: "root-interacted",
          agentThreadId: "child-thread",
          kind: "interacted",
        },
      },
      { source: "thread_read", threadId: "root-thread" },
    );

    expect(result).toMatchObject({ handled: true });
    expect(result.events).toEqual([
      expect.objectContaining({
        threadId: "root-thread",
        part: expect.objectContaining({
          kind: "subagent",
          externalSessionId: "child-thread",
          correlationKey: "codex-subagent:root-thread:child-thread",
        }),
      }),
    ]);
    expect(subagents.routeForChild("child-thread")).toMatchObject({
      parentExternalSessionId: "root-thread",
      childExternalSessionId: "child-thread",
    });
  });

  test.each(["live", "thread_read"] as const)(
    "keeps sibling communication out of child routes in %s",
    (source) => {
      const subagents = new CodexSubagentLinkState();
      const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
      const rootContext = { source: "live" as const, runtimeId: "runtime-1", threadId: "root" };
      for (const childThreadId of ["sender", "receiver"]) {
        pipeline.runLive(
          {
            kind: "item_completed",
            item: {
              type: "subAgentActivity",
              id: `spawn-${childThreadId}`,
              agentThreadId: childThreadId,
              agentPath: `/root/${childThreadId}`,
              kind: "started",
            },
          },
          rootContext,
        );
      }
      const item = {
        type: "subAgentActivity",
        id: "send-message",
        agentThreadId: "receiver",
        agentPath: "/root/receiver",
        kind: "interacted",
      };
      const ctx = { source, runtimeId: "runtime-1", threadId: "sender" };
      const result =
        source === "live"
          ? pipeline.runLiveResult({ kind: "item_completed", item }, ctx)
          : pipeline.runThreadItemResult({ index: 0, item }, ctx);

      expect(result).toEqual({ handled: true, events: [] });
      expect(subagents.routesForParent("sender", "runtime-1")).toEqual([]);
      expect(subagents.routeForChild("receiver", "runtime-1")).toMatchObject({
        parentExternalSessionId: "root",
        childExternalSessionId: "receiver",
      });
      expect(subagents.statusForChild("receiver", "runtime-1")).toBe("running");
      const completion = pipeline.runLive(
        {
          kind: "item_completed",
          item: { ...item, id: "receiver-completed", kind: "completed", completedAtMs: 2_000 },
        },
        rootContext,
      );
      expect(projectedSubagents(projectCodexCanonicalEvents(completion))).toEqual([
        expect.objectContaining({ externalSessionId: "receiver", status: "completed" }),
      ]);
    },
  );

  test("keeps explicit collab parent conflicts fail-fast", () => {
    const subagents = new CodexSubagentLinkState();
    const pipeline = createCodexEventMapperPipeline(createCodexEventMappers(subagents));
    pipeline.runLive(
      {
        kind: "item_completed",
        item: {
          type: "collabAgentToolCall",
          id: "root-spawn",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "root-thread",
          receiverThreadIds: ["child-thread"],
          agentsStates: { "child-thread": { status: "running" } },
        },
      },
      { source: "live", threadId: "root-thread" },
    );

    expect(() =>
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "other-root-spawn",
            tool: "spawnAgent",
            status: "completed",
            senderThreadId: "other-root-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: { "child-thread": { status: "running" } },
          },
        },
        { source: "live", threadId: "other-root-thread" },
      ),
    ).toThrow("already linked to parent");
  });

  test("projects thread-read collab items to subagent history instead of generic collab tools", () => {
    const pipeline = createCodexEventMapperPipeline();
    const result = pipeline.runThreadItemResult(
      {
        index: 0,
        timestamp: "2026-05-09T00:00:00.000Z",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-history",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "parent-thread",
          receiverThreadIds: ["child-thread"],
          prompt: "Summarize the failing tests",
          agentsStates: {
            "child-thread": { status: "completed", message: "Done" },
          },
        },
      },
      {
        source: "thread_read",
        threadId: "parent-thread",
        timestamp: "2026-05-09T00:00:00.000Z",
      },
    );

    expect(result.handled).toBe(true);
    const [message] = projectCodexCanonicalEventsToHistory(result.events);
    expect(message?.parts).toEqual([
      expect.objectContaining({
        kind: "subagent",
        correlationKey: "codex-subagent:parent-thread:spawn-history",
        status: "completed",
        responsePreview: "Done",
        externalSessionId: "child-thread",
        description: "Summarize the failing tests",
      }),
    ]);
    expect(message?.parts).not.toEqual([
      expect.objectContaining({
        kind: "tool",
        tool: "collab.spawnAgent",
      }),
    ]);
  });

  test("does not mark linked children completed from aggregate-only sendInput updates", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    pipeline.runLive(
      {
        kind: "item_completed",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-1",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "parent-thread",
          receiverThreadIds: ["child-thread"],
          agentsStates: {
            "child-thread": { status: "running" },
          },
        },
      },
      ctx,
    );

    const sendInputEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "send-1",
            tool: "sendInput",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: {},
          },
        },
        ctx,
      ),
    );
    const erroredEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "wait-1",
            tool: "wait",
            status: "failed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: {
              "child-thread": { status: "errored", message: "Child failed" },
            },
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(sendInputEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:spawn-1",
        status: "running",
        externalSessionId: "child-thread",
      }),
    ]);
    expect(projectedSubagents(erroredEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:spawn-1",
        status: "error",
        error: "Child failed",
        externalSessionId: "child-thread",
      }),
    ]);
  });

  test("rejects terminal receiver updates without child agent state", () => {
    const pipeline = createCodexEventMapperPipeline();

    expect(() =>
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "wait-1",
            tool: "wait",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: {},
          },
        },
        {
          source: "live",
          threadId: "parent-thread",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    ).toThrow("missing collab agent state");
  });

  test("lets later source-backed child errors override earlier completed state", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    pipeline.runLive(
      {
        kind: "item_completed",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-1",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "parent-thread",
          receiverThreadIds: ["child-thread"],
          agentsStates: {
            "child-thread": { status: "completed", message: "Spawned" },
          },
        },
      },
      ctx,
    );

    const erroredEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "wait-1",
            tool: "wait",
            status: "failed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: {
              "child-thread": { status: "errored", message: "Tests failed" },
            },
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(erroredEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:spawn-1",
        status: "error",
        error: "Tests failed",
        externalSessionId: "child-thread",
      }),
    ]);
    expect(projectedSubagents(erroredEvents)[0]?.responsePreview).toBeUndefined();
  });

  test("keeps completed subagent status after later close cleanup", () => {
    const pipeline = createCodexEventMapperPipeline();
    const ctx = {
      source: "live" as const,
      threadId: "parent-thread",
      timestamp: "2026-05-09T00:00:00.000Z",
    };
    pipeline.runLive(
      {
        kind: "item_completed",
        item: {
          type: "collabAgentToolCall",
          id: "spawn-1",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "parent-thread",
          receiverThreadIds: ["child-thread"],
          agentsStates: {
            "child-thread": { status: "completed", message: "Done" },
          },
        },
      },
      ctx,
    );

    const closeEvents = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "collabAgentToolCall",
            id: "close-1",
            tool: "closeAgent",
            status: "completed",
            senderThreadId: "parent-thread",
            receiverThreadIds: ["child-thread"],
            agentsStates: {},
          },
        },
        ctx,
      ),
    );

    expect(projectedSubagents(closeEvents)).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:spawn-1",
        status: "completed",
        responsePreview: "Done",
        externalSessionId: "child-thread",
      }),
    ]);
  });

  test("keeps cancelled subagent status after idle inventory refresh", () => {
    const subagents = new CodexSubagentLinkState();
    const cancelled = subagents.upsertLink({
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "activity-1",
      status: "cancelled",
    });

    expect(cancelled).toEqual(expect.objectContaining({ status: "cancelled" }));

    subagents.recordThread({
      id: "child-thread",
      cwd: "/repo",
      startedAt: "2026-05-09T00:00:00.000Z",
      updatedAtMs: Date.parse("2026-05-09T00:01:00.000Z"),
      title: "Child",
      status: { classification: "idle" },
      parentThreadId: "parent-thread",
      agentNickname: null,
      agentRole: null,
      subAgentSource: null,
    });

    expect(
      subagents.upsertLink({
        parentThreadId: "parent-thread",
        childThreadId: "child-thread",
        itemId: "probe-1",
        status: "running",
      }),
    ).toEqual(expect.objectContaining({ status: "cancelled" }));
  });

  test("fails fast when one Codex child is linked to two parents", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      parentThreadId: "parent-a",
      childThreadId: "child-thread",
      itemId: "spawn-a",
      status: "running",
    });

    expect(() =>
      subagents.upsertLink({
        parentThreadId: "parent-b",
        childThreadId: "child-thread",
        itemId: "spawn-b",
        status: "running",
      }),
    ).toThrow("already linked to parent");
  });
});

describe("Codex file change event mapper", () => {
  test("projects live patch updates to running file-change tool parts", () => {
    const pipeline = createCodexEventMapperPipeline();
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "notification",
          notification: {
            method: "item/fileChange/patchUpdated",
            params: {
              itemId: "patch-1",
              changes: [
                {
                  path: "src/new.ts",
                  kind: { type: "add" },
                  diff: "created\n",
                },
              ],
            },
          },
        },
        {
          source: "live",
          threadId: "thread-1",
          turnId: "turn-1",
          timestamp: "2026-05-09T00:00:00.000Z",
        },
      ),
    );

    expect(projectedTool(events)).toEqual(
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "tool",
          tool: "apply_patch",
          toolType: "file_edit",
          status: "running",
          fileDiffs: [
            {
              file: "src/new.ts",
              type: "added",
              additions: 1,
              deletions: 0,
              diff: "--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,1 @@\n+created\n",
            },
          ],
        }),
      }),
    );
  });
});

describe("Codex compaction event mapper", () => {
  test("projects live context compaction starts to session events", () => {
    const pipeline = createCodexEventMapperPipeline();
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_started",
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
        {
          source: "live",
          threadId: "thread-1",
          timestamp: "2026-05-18T21:00:00.000Z",
        },
      ),
    );

    expect(events).toEqual([
      {
        type: "session_compaction_started",
        externalSessionId: "thread-1",
        timestamp: "2026-05-18T21:00:00.000Z",
        messageId: "compact-live",
        message: "Session compaction started.",
      },
    ]);
  });

  test("projects live context compaction items to session events", () => {
    const pipeline = createCodexEventMapperPipeline();
    const events = projectCodexCanonicalEvents(
      pipeline.runLive(
        {
          kind: "item_completed",
          item: {
            type: "contextCompaction",
            id: "compact-live",
          },
        },
        {
          source: "live",
          threadId: "thread-1",
          turnId: "turn-1",
          timestamp: "2026-05-18T21:00:00.000Z",
        },
      ),
    );

    expect(events).toEqual([
      {
        type: "session_compacted",
        externalSessionId: "thread-1",
        timestamp: "2026-05-18T21:00:00.000Z",
        messageId: "compact-live",
        message: "Session compacted.",
      },
    ]);
  });

  test("projects thread-read context compaction items to session notice history", () => {
    const pipeline = createCodexEventMapperPipeline();
    const result = pipeline.runThreadItemResult(
      {
        index: 3,
        timestamp: "2026-05-18T21:00:00.000Z",
        item: {
          type: "contextCompaction",
          id: "compact-1",
        },
      },
      {
        source: "thread_read",
        threadId: "thread-1",
        timestamp: "2026-05-18T21:00:00.000Z",
      },
    );

    expect(projectCodexCanonicalEventsToHistory(result.events)).toEqual([
      {
        messageId: "compact-1",
        role: "system",
        timestamp: "2026-05-18T21:00:00.000Z",
        text: "Session compacted.",
        notice: {
          tone: "info",
          reason: "session_compacted",
          title: "Compacted",
        },
        parts: [],
      },
    ]);
  });

  test("does not map unknown notifications as compaction", () => {
    const pipeline = createCodexEventMapperPipeline();
    const result = pipeline.runLiveResult(
      {
        kind: "notification",
        notification: {
          method: "thread/status/changed",
          params: { status: "thinking" },
        },
      },
      {
        source: "live",
        threadId: "thread-1",
      },
    );

    expect(result).toEqual({ events: [], handled: false });
  });
});
