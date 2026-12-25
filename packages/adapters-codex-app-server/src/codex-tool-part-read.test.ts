import { describe, expect, mock, test } from "bun:test";
import type {
  CodexAppServerThread,
  CodexAppServerThreadItem,
  CodexAppServerTurn,
} from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import {
  codexSessionRuntimeRef,
  codexThreadFixture,
  codexTurnFixture,
  createAdapterWithTransport,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import {
  codexAgentMessageItemFixture,
  codexCollabAgentToolCallFixture,
  codexCommandExecutionItemFixture,
  codexSubAgentActivityItemFixture,
  codexUserMessageItemFixture,
} from "./test-fixtures/codex-protocol";
import type { CodexAppServerAdapterOptions, CodexJsonRpcRequest } from "./types";

const ref = codexSessionRuntimeRef("thread-idle");

const threadTurns = (count: number): CodexAppServerTurn[] =>
  Array.from({ length: count }, (_, index) =>
    codexTurnFixture({
      id: `turn-${index}`,
      status: "completed",
      startedAt: index * 10,
      completedAt: index * 10 + 5,
      items: [
        codexUserMessageItemFixture({
          id: `user-${index}`,
          content: [{ type: "text", text: `Question ${index}`, text_elements: [] }],
        }),
        codexCommandExecutionItemFixture({
          id: `command-${index}`,
          aggregatedOutput: `Output ${index}`,
        }),
        { type: "imageView", id: `image-${index}`, path: `/repo/${index}.png` },
        { type: "plan", id: `plan-${index}`, text: `Plan ${index}` },
      ],
    }),
  );

const createReader = (
  turns: CodexAppServerTurn[],
  {
    historyMode = "paginated",
    itemsReadError,
    beforeItemsRead,
    missingThreadId,
    threads = {},
    ...options
  }: Partial<CodexAppServerAdapterOptions> & {
    historyMode?: "paginated" | "legacy";
    itemsReadError?: Error;
    /** Runs before Codex answers an item read of this turn. */
    beforeItemsRead?: (turnId: string) => Promise<void>;
    missingThreadId?: string | undefined;
    /** Fields of the read thread and of other threads. */
    threads?: Record<string, Partial<CodexAppServerThread>>;
  } = {},
) => {
  const base = new RecordingTransport("runtime-live", false);
  const calls: CodexJsonRpcRequest[] = [];
  const adapter = createAdapterWithTransport(
    {
      request: async (request) => {
        calls.push(request);
        if (request.method === "thread/read") {
          const { threadId } = request.params;
          return {
            thread: codexThreadFixture({
              id: threadId,
              status: { type: "idle" },
              historyMode,
              ...threads[threadId],
            }),
          };
        }
        if (request.method === "thread/turns/list") {
          const { threadId, cursor, limit, sortDirection, itemsView } = request.params;
          if (threadId === missingThreadId) throw new Error(`thread not loaded: ${threadId}`);
          const saved = threads[threadId]?.turns ?? turns;
          const ordered = sortDirection === "desc" ? saved.toReversed() : saved;
          const start = Number(cursor ?? 0);
          const end = start + (limit ?? 100);
          return {
            data: ordered
              .slice(start, end)
              .map((turn) =>
                itemsView === "notLoaded" ? { ...turn, items: [], itemsView } : turn,
              ),
            nextCursor: end < ordered.length ? String(end) : null,
            backwardsCursor: null,
          };
        }
        if (request.method === "thread/items/read") {
          if (itemsReadError) throw itemsReadError;
          const { turnId, itemIds } = request.params;
          await beforeItemsRead?.(turnId);
          const items = turns.find((turn) => turn.id === turnId)?.items ?? [];
          return {
            data: items
              .filter((item) => itemIds.includes(item.id))
              .map((item) => ({ turnId, item })),
          };
        }
        return base.request(request);
      },
    },
    { readRuntimeVersion: () => "codex-cli 0.163.0", ...options },
  );
  const count = (method: string) => calls.filter((call) => call.method === method).length;
  const fullReads = () =>
    calls.filter((call) => call.method === "thread/turns/list" && call.params.itemsView === "full")
      .length;
  return { adapter, calls, count, fullReads };
};

const toolPartsOf = (history: AgentSessionHistoryMessage[]) =>
  history.flatMap(({ parts }) => parts.filter((part) => part.kind === "tool"));

describe("Codex tool part reads", () => {
  test("reads each tool part as the full history shows it, without the full history", async () => {
    const { adapter, calls, fullReads } = createReader(threadTurns(3));
    const parts = toolPartsOf(await adapter.loadSessionHistory(ref));
    expect(parts).toHaveLength(9);
    calls.length = 0;

    for (const part of parts) {
      const { partId, callId } = part;
      const history = await adapter.loadSessionHistory({ ...ref, toolPart: { partId, callId } });
      expect(toolPartsOf(history)).toEqual([part]);
    }
    expect(fullReads()).toBe(0);
  });

  test("asks the oldest turns first and stops at the match", async () => {
    const { adapter, calls, count } = createReader(threadTurns(150));
    const read = async (id: string) => {
      calls.length = 0;
      const history = await adapter.loadSessionHistory({
        ...ref,
        toolPart: { partId: id, callId: id },
      });
      return toolPartsOf(history).map(({ partId }) => partId);
    };

    expect(await read("command-0")).toEqual(["command-0"]);
    expect([count("thread/turns/list"), count("thread/items/read")]).toEqual([1, 16]);
    expect(await read("command-149")).toEqual(["command-149"]);
    expect([count("thread/turns/list"), count("thread/items/read")]).toEqual([2, 150]);
  });

  test.each([
    ["a legacy thread", { historyMode: "legacy" as const }, "command-0"],
    ["Codex 0.162.0", { readRuntimeVersion: () => "0.162.0" }, "command-0"],
    ["an unknown Codex version", { readRuntimeVersion: () => null }, "command-0"],
    ["a part with its own call ID", {}, "request-1"],
  ])("reads the full history for %s", async (_name, options, callId) => {
    const { adapter, count, fullReads } = createReader(threadTurns(2), options);

    const history = await adapter.loadSessionHistory({
      ...ref,
      toolPart: { partId: "command-0", callId },
    });

    expect(toolPartsOf(history)).toHaveLength(6);
    expect(count("thread/items/read")).toBe(0);
    expect(fullReads()).toBe(1);
  });

  test("returns the first tool part when turns repeat a call ID", async () => {
    // A model provider chooses the call IDs, and Codex keeps an equal ID in each turn.
    const id = "call_0";
    const items: CodexAppServerThreadItem[] = [
      codexCollabAgentToolCallFixture({
        id,
        tool: "spawnAgent",
        status: "completed",
        senderThreadId: ref.externalSessionId,
      }),
      codexCommandExecutionItemFixture({ id, aggregatedOutput: "First" }),
      codexCommandExecutionItemFixture({ id, aggregatedOutput: "Second" }),
    ];
    const turns = items.map((item, index) =>
      codexTurnFixture({ id: `turn-${index}`, status: "completed", items: [item] }),
    );
    const { adapter } = createReader(turns);

    const [first] = toolPartsOf(await adapter.loadSessionHistory(ref));
    expect(first).toMatchObject({ partId: id, output: "First" });
    const history = await adapter.loadSessionHistory({
      ...ref,
      toolPart: { partId: id, callId: id },
    });
    expect(toolPartsOf(history)[0]).toEqual(first!);
  });

  test("reads a legacy fork with the owners of its inherited subagents", async () => {
    const parent = "parent";
    const child = "child";
    const inherited = codexTurnFixture({
      id: "inherited",
      status: "completed",
      startedAt: 1,
      completedAt: 2,
      items: [
        codexSubAgentActivityItemFixture({ id: "spawn", kind: "started", agentThreadId: child }),
        codexCommandExecutionItemFixture({ id: "command" }),
      ],
    });
    const { adapter, fullReads } = createReader([inherited], {
      historyMode: "legacy",
      threads: {
        [ref.externalSessionId]: { forkedFromId: parent, createdAt: 5 },
        [parent]: { turns: [inherited] },
        [child]: { parentThreadId: parent },
      },
    });

    const parts = toolPartsOf(await adapter.loadSessionHistory(ref));
    expect(parts).toMatchObject([{ partId: "command" }]);
    const history = await adapter.loadSessionHistory({
      ...ref,
      toolPart: { partId: "command", callId: "command" },
    });
    expect(toolPartsOf(history)).toEqual(parts);
    expect(fullReads()).toBe(2);
  });

  test.each([
    ["a missing ancestor", {}, "not loaded"],
    ["mismatched parent metadata", { parentThreadId: "other" }, "declares parent 'other'"],
    ["a mismatched subagent owner", { parentThreadId: "parent" }, "does not match its parent"],
  ])("fails a paginated fork with %s as the full history does", async (name, fork, message) => {
    const inherited = codexTurnFixture({
      id: "inherited",
      status: "completed",
      startedAt: 1,
      completedAt: 2,
      items: [
        codexSubAgentActivityItemFixture({ id: "spawn", kind: "started", agentThreadId: "child" }),
        codexCommandExecutionItemFixture({ id: "command" }),
      ],
    });
    const { adapter, calls } = createReader([inherited], {
      missingThreadId: name === "a missing ancestor" ? "parent" : undefined,
      threads: {
        [ref.externalSessionId]: { forkedFromId: "parent", createdAt: 5, ...fork },
        parent: { turns: [inherited] },
        child: { parentThreadId: "other" },
      },
    });

    await expect(adapter.loadSessionHistory(ref)).rejects.toThrow(message);
    const fullReadCalls = calls.splice(0);
    await expect(
      adapter.loadSessionHistory({ ...ref, toolPart: { partId: "command", callId: "command" } }),
    ).rejects.toThrow(message);
    expect(calls).toEqual(fullReadCalls);
  });

  test("makes the requests of the full history once for a legacy thread", async () => {
    const { adapter, calls } = createReader(threadTurns(2), { historyMode: "legacy" });
    await adapter.loadSessionHistory(ref);
    const fullReadCalls = calls.splice(0);

    await adapter.loadSessionHistory({
      ...ref,
      toolPart: { partId: "command-0", callId: "command-0" },
    });

    expect(calls).toEqual(fullReadCalls);
  });

  test("restores background questions from a full history read of one part", async () => {
    const question = codexAgentMessageItemFixture({
      id: "question",
      text: "Which one?",
      delivery: "async",
      questions: [{ title: "Which one?", options: ["A", "B"] }],
    });
    const turns = [
      codexTurnFixture({
        id: "turn",
        status: "completed",
        items: [question, codexCommandExecutionItemFixture({ id: "command" })],
      }),
    ];
    const mutation = mock(async () => {});
    const { adapter } = createReader(turns, {
      historyMode: "legacy",
      onLiveSessionMutation: mutation,
    });
    await adapter.resumeSession(ref);
    mutation.mockClear();

    await adapter.loadSessionHistory({
      ...ref,
      toolPart: { partId: "command", callId: "command" },
    });

    expect(mutation).toHaveBeenCalledTimes(1);
  });

  /** Starts a turn with one running command that Codex has not saved. */
  const startRunningCommand = async (
    options: Pick<NonNullable<Parameters<typeof createReader>[1]>, "beforeItemsRead"> = {},
    earlierTurns = 1,
  ) => {
    const stream = createRuntimeStreamSubscription();
    const turn = codexTurnFixture({ id: "active", status: "inProgress", items: [] });
    const reader = createReader([...threadTurns(earlierTurns), turn], {
      ...options,
      subscribeEvents: stream.subscribeEvents,
    });
    const { adapter } = reader;
    await adapter.resumeSession(ref);
    const ids = { threadId: ref.externalSessionId, turnId: turn.id };
    stream.emitNotification({ method: "turn/started", params: { ...ids, turn } });
    const item = codexCommandExecutionItemFixture({
      id: "running",
      status: "inProgress",
      aggregatedOutput: "Before",
      exitCode: null,
    });
    stream.emitNotification({
      method: "item/started",
      params: { ...ids, item, startedAtMs: 1000 },
    });
    await flushCodexAdapterWork();
    const complete = async () => {
      const done = codexCommandExecutionItemFixture({ id: item.id, aggregatedOutput: "Done" });
      stream.emitNotification({
        method: "item/completed",
        params: { ...ids, item: done, completedAtMs: 2000 },
      });
      await flushCodexAdapterWork();
      return () => turn.items.push(done);
    };
    const startSecond = async () => {
      stream.emitNotification({
        method: "item/commandExecution/outputDelta",
        params: { ...ids, itemId: item.id, delta: " after" },
      });
      stream.emitNotification({
        method: "item/started",
        params: { ...ids, item: { ...item, id: "second" }, startedAtMs: 1500 },
      });
      await flushCodexAdapterWork();
    };
    const read = async (id = item.id) =>
      toolPartsOf(
        await adapter.loadSessionHistory({
          ...ref,
          toolPart: { partId: id, callId: id },
        }),
      );
    return { adapter, complete, read, startSecond };
  };

  test("finds a running command that Codex has not saved", async () => {
    const { adapter, read } = await startRunningCommand();
    try {
      expect(await read()).toMatchObject([
        { partId: "running", status: "running", output: "Before" },
      ]);
    } finally {
      await adapter.releaseRuntime("runtime-live");
    }
  });

  test.each([
    ["running", "Before after"],
    ["second", "Before"],
  ])("shows the live state of the command %s at the end of the search", async (id, output) => {
    let startSecond: (() => Promise<void>) | undefined;
    const running = await startRunningCommand(
      {
        beforeItemsRead: async (turnId) => {
          if (turnId === "turn-0") await startSecond?.();
        },
      },
      20,
    );
    startSecond = running.startSecond;
    try {
      expect(await running.read(id)).toMatchObject([{ partId: id, output }]);
    } finally {
      await running.adapter.releaseRuntime("runtime-live");
    }
  });

  test("keeps a command that ends while Codex answers the search", async () => {
    let complete: (() => Promise<() => void>) | undefined;
    const running = await startRunningCommand({
      beforeItemsRead: async (turnId) => {
        // Codex reads its store for the active turn, then the command ends, then the answer arrives.
        if (turnId === "active") await complete?.();
      },
    });
    complete = running.complete;
    try {
      expect(await running.read()).toMatchObject([{ partId: "running", output: "Before" }]);
    } finally {
      await running.adapter.releaseRuntime("runtime-live");
    }
  });

  test("returns no part for an item that the thread no longer has", async () => {
    const { adapter, fullReads } = createReader(threadTurns(2));
    const toolPart = { partId: "gone", callId: "gone" };

    expect(toolPartsOf(await adapter.loadSessionHistory({ ...ref, toolPart }))).toEqual([]);
    expect(fullReads()).toBe(0);
  });

  test("reports a failed item read", async () => {
    const { adapter, fullReads } = createReader(threadTurns(2), {
      itemsReadError: new Error("failed to read thread items"),
    });
    const toolPart = { partId: "command-0", callId: "command-0" };

    await expect(adapter.loadSessionHistory({ ...ref, toolPart })).rejects.toThrow(
      "failed to read thread items",
    );
    expect(fullReads()).toBe(0);
  });

  test("rejects a session of another directory before it reads an item", async () => {
    const { adapter, count } = createReader(threadTurns(1), {
      directoriesMatch: async () => false,
    });
    const toolPart = { partId: "command-0", callId: "command-0" };

    await expect(adapter.loadSessionHistory({ ...ref, toolPart })).rejects.toThrow(
      "does not match the selected session",
    );
    expect(count("thread/items/read")).toBe(0);
  });
});
