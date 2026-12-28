import { describe, expect, test } from "bun:test";
import type {
  CodexAppServerThreadReadResponse,
  CodexAppServerThreadStatus,
  CodexAppServerThreadTurnsListParams,
  CodexAppServerTurn,
} from "@openducktor/contracts";
import { createCodexAppServerClient } from "./app-server-client";
import { codexThreadFixture, codexTurnFixture } from "./codex-app-server-adapter.test-harness";
import { CodexThreadInventoryReader } from "./codex-thread-inventory";
import {
  codexRpcRequestError,
  EMPTY_ROLLOUT_MESSAGE,
  NESTED_EMPTY_ROLLOUT_MESSAGE,
} from "./test-fixtures/codex-rpc-error";
import type { CodexAppServerClient, CodexJsonRpcRequest } from "./types";

type InventoryClientOverrides = Partial<
  Pick<CodexAppServerClient, "threadRead" | "threadTurnsList">
>;

const createInventoryClient = (overrides: InventoryClientOverrides): CodexAppServerClient => ({
  ...createCodexAppServerClient({
    request: async (request) => {
      throw new Error(`Unexpected Codex request in inventory test: ${request.method}`);
    },
  }),
  ...overrides,
});

const threadReadResponse = (
  id: string,
  cwd = "/repo",
  status: CodexAppServerThreadStatus = { type: "idle" },
  turns: CodexAppServerTurn[] = [
    codexTurnFixture({ id: "turn-1", status: "completed", items: [] }),
  ],
): CodexAppServerThreadReadResponse => ({
  thread: codexThreadFixture({
    id,
    cwd,
    createdAt: 1,
    updatedAt: 2,
    preview: "Stored thread",
    status,
    turns,
  }),
});

describe("CodexThreadInventoryReader", () => {
  test("reads every parent turn id with summary-only pagination", async () => {
    const calls: CodexAppServerThreadTurnsListParams[] = [];
    const reader = new CodexThreadInventoryReader(async (left, right) => left === right);
    const client = createInventoryClient({
      threadTurnsList: async (params) => {
        calls.push(params);
        return params.cursor
          ? { data: [{ id: "turn-2" }], nextCursor: null }
          : { data: [{ id: "turn-1" }], nextCursor: "page-2" };
      },
    });

    const turnIds = await reader.readThreadTurnIds(client, "parent-thread");

    expect([...turnIds]).toEqual(["turn-1", "turn-2"]);
    expect(calls).toEqual([
      {
        threadId: "parent-thread",
        cursor: null,
        limit: 100,
        sortDirection: "asc",
        itemsView: "summary",
      },
      {
        threadId: "parent-thread",
        cursor: "page-2",
        limit: 100,
        sortDirection: "asc",
        itemsView: "summary",
      },
    ]);
  });

  test("reads stored threads for history without resuming them", async () => {
    const reader = new CodexThreadInventoryReader(async (left, right) => left === right);
    const calls: CodexJsonRpcRequest[] = [];
    const pagedTurns: CodexAppServerTurn[] = [
      codexTurnFixture({
        id: "turn-1",
        status: "completed",
        items: [
          {
            type: "userMessage",
            id: "user-live-id",
            content: [{ type: "text", text: "Inspect the transcript." }],
          },
          {
            type: "agentMessage",
            id: "msg-live-id",
            text: "The transcript is intact.",
            phase: "final_answer",
          },
        ],
      }),
    ];
    const client = createInventoryClient({
      threadRead: async (params: Parameters<CodexAppServerClient["threadRead"]>[0]) => {
        calls.push({ method: "thread/read", params });
        return threadReadResponse("thread-idle", "/repo", { type: "idle" }, []);
      },
      threadTurnsList: async (params: Parameters<CodexAppServerClient["threadTurnsList"]>[0]) => {
        calls.push({ method: "thread/turns/list", params });
        return { data: pagedTurns, nextCursor: null };
      },
    });

    const historyLoad = await reader.readThreadHistory(client, {
      externalSessionId: "thread-idle",
      workingDirectory: "/repo",
    });

    expect(historyLoad).toEqual(
      threadReadResponse("thread-idle", "/repo", { type: "idle" }, pagedTurns),
    );
    expect(calls).toEqual([
      {
        method: "thread/read",
        params: { threadId: "thread-idle", includeTurns: false },
      },
      {
        method: "thread/turns/list",
        params: {
          threadId: "thread-idle",
          cursor: null,
          limit: 100,
          sortDirection: "asc",
          itemsView: "full",
        },
      },
    ]);
  });

  test("uses an empty paginated history instead of stale thread metadata turns", async () => {
    const reader = new CodexThreadInventoryReader(async (left, right) => left === right);
    const client = createInventoryClient({
      threadRead: async () =>
        threadReadResponse("thread-idle", "/repo", { type: "idle" }, [
          {
            id: "stale-turn",
            status: "completed",
            items: [
              {
                id: "stale-message",
                type: "agentMessage",
                phase: "final_answer",
                text: "Stale metadata history",
              },
            ],
          },
        ]),
      threadTurnsList: async () => ({ data: [], nextCursor: null }),
    });

    const historyLoad = await reader.readThreadHistory(client, {
      externalSessionId: "thread-idle",
      workingDirectory: "/repo",
    });

    expect(historyLoad).toEqual(threadReadResponse("thread-idle", "/repo", { type: "idle" }, []));
  });

  test("rejects when read-only history has no stored thread", async () => {
    const reader = new CodexThreadInventoryReader(async (left, right) => left === right);
    const calls: string[] = [];
    const client = createInventoryClient({
      threadRead: async () => {
        calls.push("thread/read");
        throw new Error("thread not loaded: thread-idle");
      },
    });

    await expect(
      reader.readThreadHistory(client, {
        externalSessionId: "thread-idle",
        workingDirectory: "/repo",
      }),
    ).rejects.toThrow("thread not loaded");
    expect(calls).toEqual(["thread/read"]);
  });

  test.each([
    ["thread/read", EMPTY_ROLLOUT_MESSAGE],
    ["thread/turns/list", NESTED_EMPTY_ROLLOUT_MESSAGE],
    [
      "thread/read",
      "thread is not materialized yet: includeTurns is unavailable before first user message",
    ],
    ["thread/turns/list", "thread/turns/list is unavailable before first user message"],
  ] as const)("propagates %s failure without replacing history", async (method, message) => {
    const reader = new CodexThreadInventoryReader(async (left, right) => left === right);
    const failure = codexRpcRequestError(method, -32603, message);
    const client = createInventoryClient({
      threadRead: async () => {
        if (method === "thread/read") throw failure;
        return threadReadResponse("thread-local");
      },
      threadTurnsList: async () => {
        throw failure;
      },
    });

    await expect(
      reader.readThreadHistory(client, {
        externalSessionId: "thread-local",
        workingDirectory: "/repo",
      }),
    ).rejects.toBe(failure);
  });

  test.each([
    ["thread-idle", "/other"],
    ["other-thread", "/repo"],
  ])("rejects read-only history for native thread %s in %s", async (id, cwd) => {
    const reader = new CodexThreadInventoryReader(async (left, right) => {
      if (id !== "thread-idle")
        throw new Error("Another thread must not reach directory matching.");
      return left === right;
    });
    const calls: string[] = [];
    const client = createInventoryClient({
      threadRead: async () => {
        calls.push("thread/read");
        return threadReadResponse(id, cwd);
      },
      threadTurnsList: async () => {
        calls.push("thread/turns/list");
        return { data: [] };
      },
    });

    await expect(
      reader.readThreadHistory(client, {
        externalSessionId: "thread-idle",
        workingDirectory: "/repo",
      }),
    ).rejects.toThrow("does not match the selected session");
    expect(calls).toEqual(["thread/read"]);
  });

  test("reports directory resolution failures before reading history turns", async () => {
    const failure = new Error("Cannot resolve the session directory. Check its permissions.");
    const reader = new CodexThreadInventoryReader(async () => {
      throw failure;
    });
    const client = createInventoryClient({
      threadRead: async () => threadReadResponse("thread-idle"),
      threadTurnsList: async () => {
        throw new Error("History turns must not be read before the directory check.");
      },
    });

    await expect(
      reader.readThreadHistory(client, {
        externalSessionId: "thread-idle",
        workingDirectory: "/repo",
      }),
    ).rejects.toBe(failure);
  });
});
