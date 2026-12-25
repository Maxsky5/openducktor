import { describe, expect, test } from "bun:test";
import type { CodexAppServerTurn } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import {
  codexSessionRuntimeRef,
  codexThreadFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import {
  codexCommandExecutionItemFixture,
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
    ...options
  }: Partial<CodexAppServerAdapterOptions> & {
    historyMode?: "paginated" | "legacy";
    itemsReadError?: Error;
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
            thread: codexThreadFixture({ id: threadId, status: { type: "idle" }, historyMode }),
          };
        }
        if (request.method === "thread/turns/list") {
          const { cursor, limit, sortDirection, itemsView } = request.params;
          const ordered = sortDirection === "desc" ? turns.toReversed() : turns;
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

  test("asks the newest turns first and stops at the match", async () => {
    const { adapter, calls, count } = createReader(threadTurns(150));
    const read = async (id: string) => {
      calls.length = 0;
      const history = await adapter.loadSessionHistory({
        ...ref,
        toolPart: { partId: id, callId: id },
      });
      return toolPartsOf(history).map(({ partId }) => partId);
    };

    expect(await read("command-149")).toEqual(["command-149"]);
    expect([count("thread/turns/list"), count("thread/items/read")]).toEqual([1, 16]);
    expect(await read("command-0")).toEqual(["command-0"]);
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

  test("finds a running command that Codex has not saved", async () => {
    const stream = createRuntimeStreamSubscription();
    const turn = codexTurnFixture({ id: "active", status: "inProgress", items: [] });
    const { adapter } = createReader([...threadTurns(1), turn], {
      subscribeEvents: stream.subscribeEvents,
    });
    try {
      await adapter.resumeSession(ref);
      const sent = adapter.sendUserMessage(
        codexUserMessageInput({
          ...ref,
          parts: [{ kind: "text", text: "Run" }],
          model: { providerId: "openai", modelId: "gpt-5" },
        }),
      );
      await flushCodexAdapterWork();
      stream.emitNotification({
        method: "turn/started",
        params: { threadId: ref.externalSessionId, turn },
      });
      stream.emitNotification({
        method: "item/started",
        params: {
          threadId: ref.externalSessionId,
          turnId: turn.id,
          item: codexCommandExecutionItemFixture({
            id: "running",
            status: "inProgress",
            aggregatedOutput: "Before",
            exitCode: null,
          }),
          startedAtMs: 1000,
        },
      });
      await flushCodexAdapterWork();
      const history = await adapter.loadSessionHistory({
        ...ref,
        toolPart: { partId: "running", callId: "running" },
      });
      expect(toolPartsOf(history)).toMatchObject([
        { partId: "running", status: "running", output: "Before" },
      ]);
      void sent.catch(() => undefined);
    } finally {
      await adapter.releaseRuntime("runtime-live");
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
