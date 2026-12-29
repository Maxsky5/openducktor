import { describe, expect, test } from "bun:test";
import { MANUAL_SESSION_COMPACTION_SLASH_COMMAND } from "@openducktor/contracts";
import type { SendAgentUserMessageInput } from "@openducktor/core";
import {
  codexThreadStartResultFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createRuntimeStreamSubscription,
  createTranscriptRecorder,
  flushCodexAdapterWork,
} from "./codex-app-server-adapter.test-harness";
import type { CodexJsonRpcRequest, CodexJsonRpcTransport } from "./types";

const compactPart = () => ({
  kind: "slash_command" as const,
  command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
});

const compactMessage = codexUserMessageInput({
  externalSessionId: "thread-1",
  parts: [compactPart()],
});

describe("CodexAppServerAdapter manual compaction", () => {
  test("sends exactly one native compact request and no turn request", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const transport: CodexJsonRpcTransport = {
      async request(request) {
        calls.push(request);
        if (request.method === "thread/resume") {
          return codexThreadStartResultFixture("thread-1", "thread/resume");
        }
        if (request.method === "thread/compact/start") {
          return {};
        }
        if (request.method === "turn/start") {
          return {
            turn: codexTurnFixture({ id: "turn-follow-up", items: [], status: "inProgress" }),
          };
        }
        throw new Error(`Unexpected method '${request.method}'.`);
      },
    };
    const adapter = createAdapterWithTransport(transport);

    await adapter.resumeSession(compactMessage);
    const accepted = await adapter.sendUserMessage(compactMessage);

    expect(calls.filter((call) => call.method === "thread/compact/start")).toEqual([
      { method: "thread/compact/start", params: { threadId: "thread-1" } },
    ]);
    expect(calls.some((call) => call.method === "turn/start" || call.method === "turn/steer")).toBe(
      false,
    );
    expect(accepted.message).toBe("/compact");
    expect(accepted.parts).toEqual([{ kind: "text", text: "/compact" }]);

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-1",
        parts: [{ kind: "text", text: "continue" }],
      }),
    );
    expect(calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
  });

  test("rejects arguments before resolving a runtime or sending a request", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const adapter = createAdapterWithTransport({
      async request(request) {
        calls.push(request);
        return {};
      },
    });

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread-1",
          parts: [compactPart(), { kind: "text", text: " now" }],
        }),
      ),
    ).rejects.toThrow("must be sent without arguments or references");
    expect(calls).toEqual([]);
  });

  test("supports repository scope for manual compaction", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const adapter = createAdapterWithTransport({
      async request(request) {
        calls.push(request);
        if (request.method === "thread/resume") {
          return codexThreadStartResultFixture("thread-1", "thread/resume");
        }
        if (request.method === "thread/compact/start") {
          return {};
        }
        if (request.method === "thread/name/set") {
          return {};
        }
        throw new Error(`Unexpected method '${request.method}'.`);
      },
    });

    const repositoryMessage: SendAgentUserMessageInput = {
      ...compactMessage,
      sessionScope: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
    };
    await adapter.resumeSession(repositoryMessage);
    await adapter.sendUserMessage(repositoryMessage);
    expect(calls.map((call) => call.method)).toEqual([
      "thread/resume",
      "thread/name/set",
      "thread/compact/start",
    ]);
    expect(calls.find((call) => call.method === "thread/name/set")?.params).toEqual({
      threadId: "thread-1",
      name: "Fairnest",
    });
  });

  test("adds thread context to native request failures without a fallback turn", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const adapter = createAdapterWithTransport({
      async request(request) {
        calls.push(request);
        if (request.method === "thread/resume") {
          return codexThreadStartResultFixture("thread-1", "thread/resume");
        }
        if (request.method === "thread/compact/start") {
          throw new Error("thread is busy");
        }
        throw new Error(`Unexpected method '${request.method}'.`);
      },
    });

    await adapter.resumeSession(compactMessage);
    await expect(adapter.sendUserMessage(compactMessage)).rejects.toThrow(
      "Codex failed to compact thread 'thread-1': thread is busy",
    );
    expect(calls.some((call) => call.method === "turn/start" || call.method === "turn/steer")).toBe(
      false,
    );
  });

  test("rejects cached session route mismatches before native compaction", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const adapter = createAdapterWithTransport({
      async request(request) {
        calls.push(request);
        if (request.method === "thread/compact/start") {
          return {};
        }
        if (request.method === "thread/resume") {
          return codexThreadStartResultFixture("thread-1", "thread/resume");
        }
        throw new Error(`Unexpected method '${request.method}'.`);
      },
    });

    await adapter.resumeSession(compactMessage);
    await adapter.sendUserMessage(compactMessage);

    for (const override of [{ workspaceId: "other" }, { workingDirectory: "/other" }]) {
      await expect(
        adapter.sendUserMessage({
          ...compactMessage,
          ...override,
        }),
      ).rejects.toThrow("Cannot send Codex session 'thread-1'");
    }

    expect(calls.filter((call) => call.method === "thread/compact/start")).toHaveLength(1);
  });

  test("streams native lifecycle without registering a normal active turn", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const { events, onLiveSessionMutation } = createTranscriptRecorder("thread-1");
    const runtimeStream = createRuntimeStreamSubscription();
    const adapter = createAdapterWithTransport(
      {
        async request(request) {
          calls.push(request);
          if (request.method === "thread/resume") {
            return codexThreadStartResultFixture("thread-1", "thread/resume");
          }
          if (request.method === "thread/compact/start") {
            return {};
          }
          throw new Error(`Unexpected method '${request.method}'.`);
        },
      },
      { subscribeEvents: runtimeStream.subscribeEvents, onLiveSessionMutation },
    );
    await adapter.resumeSession(compactMessage);
    await adapter.sendUserMessage(compactMessage);
    runtimeStream.emitNotification({
      method: "item/started",
      params: {
        threadId: "thread-1",
        turnId: "compact-turn-1",
        startedAtMs: 1_778_112_001_000,
        item: { type: "contextCompaction", id: "compact-item-1" },
      },
    });
    runtimeStream.emitNotification({
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "compact-turn-1",
        completedAtMs: 1_778_112_002_000,
        item: { type: "contextCompaction", id: "compact-item-1" },
      },
    });
    runtimeStream.emitNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: codexTurnFixture({
          id: "compact-turn-1",
          status: "completed",
          completedAt: 1_778_112_003,
          items: [],
        }),
      },
    });
    runtimeStream.emitNotification({
      method: "thread/status/changed",
      params: { threadId: "thread-1", status: { type: "idle" } },
    });
    await flushCodexAdapterWork();

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "session_compaction_started",
          messageId: "compact-item-1",
        }),
        expect.objectContaining({ type: "session_compacted", messageId: "compact-item-1" }),
        expect.objectContaining({ type: "session_idle" }),
      ]),
    );
    expect(events.some((event) => event.type === "user_message")).toBe(false);
    expect(events.filter((event) => event.type === "session_idle")).toHaveLength(1);
    expect(calls.some((call) => call.method === "turn/start" || call.method === "turn/steer")).toBe(
      false,
    );
  });

  test("does not synthesize a user message before synchronous compaction lifecycle events", async () => {
    const runtimeStream = createRuntimeStreamSubscription();
    const { events, onLiveSessionMutation } = createTranscriptRecorder("thread-1");
    const adapter = createAdapterWithTransport(
      {
        async request(request) {
          if (request.method === "thread/resume") {
            return codexThreadStartResultFixture("thread-1", "thread/resume");
          }
          if (request.method === "thread/compact/start") {
            runtimeStream.emitNotification({
              method: "item/started",
              params: {
                threadId: "thread-1",
                turnId: "compact-turn-1",
                startedAtMs: 1_778_112_001_000,
                item: { type: "contextCompaction", id: "compact-item-1" },
              },
            });
            await flushCodexAdapterWork();
            return {};
          }
          throw new Error(`Unexpected method '${request.method}'.`);
        },
      },
      { subscribeEvents: runtimeStream.subscribeEvents, onLiveSessionMutation },
    );

    await adapter.resumeSession(compactMessage);
    await adapter.sendUserMessage(compactMessage);

    expect(events.map((event) => event.type)).toEqual(["session_compaction_started"]);
  });
});
