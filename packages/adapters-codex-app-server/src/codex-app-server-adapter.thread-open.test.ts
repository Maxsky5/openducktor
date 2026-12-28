import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  codexSessionRef,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexThreadStartResultFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import type { AgentEvent } from "@openducktor/core";
import {
  codexCommandExecutionItemFixture,
  codexTurnFixture,
  codexTokenUsageFixture,
} from "./test-fixtures/codex-protocol";

const tokenUsageNotification = (totalTokens: number, threadId = "thread/start-runtime-live") => ({
  method: "thread/tokenUsage/updated",
  params: {
    threadId,
    turnId: "turn-1",
    tokenUsage: codexTokenUsageFixture(totalTokens),
  },
});

describe("CodexAppServerAdapter thread opens and context usage", () => {
  test.each([
    ["gpt-5.5", {}, 272_000],
    [
      "gpt-5.5",
      { model_context_window: 1_050_000, model_auto_compact_token_limit: 96_000 },
      96_000,
    ],
    ["gpt-5.5", { model_provider: "custom" }, undefined],
    ["unlisted", { model_context_window: 128_000 }, 128_000],
    [
      "custom-model",
      {
        model_provider: "custom",
        model_context_window: 128_000,
        model_auto_compact_token_limit: 96_000,
      },
      96_000,
    ],
    ["unlisted", { model_auto_compact_token_limit: 96_000 }, undefined],
  ])("reads the effective handoff limit for %s", async (modelId, config, expected) => {
    const transport = new RecordingTransport("runtime-live", false);
    const request = transport.request.bind(transport);
    transport.request = async (input) =>
      input.method === "config/read" ? { config, layers: null } : request(input);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await expect(adapter.loadHandoffContextWindow(codexSessionRef(), modelId)).resolves.toBe(
      expected,
    );
  });

  test("can send from a recovered session whose runtime reasoning effort is null", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const request = transport.request.bind(transport);
    transport.request = async (input) => {
      if (input.method === "thread/resume") {
        return {
          ...codexThreadStartResultFixture("thread-idle", "thread/resume"),
          reasoningEffort: null,
        };
      }
      return request(input);
    };
    const { adapter } = createHarness({ transportFactory: () => transport });

    await adapter.resumeSession(codexSessionRef("thread-idle"));
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.model).toEqual({
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-5",
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-idle",
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    const turn = transport.calls.find((call) => call.method === "turn/start");
    expect(turn?.params).toMatchObject({ threadId: "thread-idle", model: "gpt-5" });
    expect(turn?.params).not.toHaveProperty("effort");
  });

  test.each(["transition", "resume", "import"])(
    "restores unfinished items before deltas on %s",
    async (mode) => {
      const stream = createRuntimeStreamSubscription();
      const transport = new RecordingTransport("runtime-live", false);
      const events: AgentEvent[] = [];
      const { adapter } = createHarness({
        transportFactory: () => transport,
        subscribeEvents: stream.subscribeEvents,
        onLiveSessionMutation: ({ transcriptEvents }) => {
          events.push(...transcriptEvents);
        },
      });
      const ref = codexSessionRef();
      const threadId = ref.externalSessionId;
      const request = transport.request.bind(transport);
      transport.request = async (input, onResponse?: () => void) => {
        if (input.method !== "thread/resume") return request(input);
        expect(input.params.excludeTurns).toBe(true);
        const result = codexThreadStartResultFixture(threadId, "thread/resume", "inProgress");
        const command = codexCommandExecutionItemFixture({
          id: "command",
          status: "inProgress",
          exitCode: null,
          startedAtMs: 2000,
          aggregatedOutput: "before ",
        });
        const turn = codexTurnFixture({
          id: "turn-1",
          status: "inProgress",
          items: [
            { type: "sleep", id: "done", durationMs: 1000, startedAtMs: 1000, completedAtMs: 2000 },
            {
              type: "sleep",
              id: "waiting",
              durationMs: 60000,
              startedAtMs: 2000,
              completedAtMs: null,
            },
            command,
          ],
        });
        if (mode === "transition") {
          stream.emitNotification({
            method: "turn/completed",
            params: {
              threadId,
              turn: z
                .json()
                .parse(codexTurnFixture({ id: "previous", status: "completed", items: [] })),
            },
          });
          stream.emitNotification({
            method: "turn/started",
            params: { threadId, turn: z.json().parse({ ...turn, items: [] }) },
          });
          stream.emitNotification({
            method: "item/started",
            params: {
              threadId,
              turnId: turn.id,
              startedAtMs: 2000,
              item: z.json().parse({ ...command, aggregatedOutput: "" }),
            },
          });
        }
        stream.emitNotification({
          method: "item/commandExecution/outputDelta",
          params: { threadId, turnId: turn.id, itemId: "command", delta: "before " },
        });
        onResponse?.();
        stream.emitNotification(tokenUsageNotification(1000, threadId));
        stream.emitNotification({
          method: "item/commandExecution/outputDelta",
          params: { threadId, turnId: turn.id, itemId: "command", delta: "after" },
        });
        return {
          ...result,
          initialTurnsPage: { data: [turn], nextCursor: null, backwardsCursor: null },
        };
      };
      if (mode === "import") {
        const handle = await adapter.openExistingSession(ref);
        expect(events).toEqual([]);
        await handle.attach();
      } else {
        await adapter.resumeSession({ ...codexStartSessionInput(), externalSessionId: threadId });
      }
      expect(adapter.readSessionContextUsage("runtime-live", threadId)).toMatchObject({
        totalTokens: 1000,
      });
      const parts = events.flatMap((event) =>
        event.type === "assistant_part" && event.part.kind === "tool" ? [event.part] : [],
      );
      expect(parts).toMatchObject([
        { partId: "waiting", title: "Sleeping for 60 s", status: "running" },
        { partId: "command", output: "before " },
        { partId: "command", output: "before after" },
      ]);
      if (mode === "transition") {
        const beforeReplay = events.slice(
          0,
          events.findIndex((event) => event.type === "assistant_part"),
        );
        expect(beforeReplay.map((event) => event.type)).toContain("session_idle");
        await adapter.updateSessionModel({
          ...ref,
          model: { providerId: "codex", modelId: "gpt-5", variant: "high" },
        });
        expect(transport.calls.at(-1)).toMatchObject({
          method: "turn/settings/update",
          params: { threadId, turnId: "turn-1" },
        });
      }
      await adapter.releaseRuntime("runtime-live");
    },
  );

  test("reads stream usage without a Codex resume", async () => {
    const runtimeStream = createRuntimeStreamSubscription();
    const { adapter, transports } = createHarness({
      subscribeEvents: runtimeStream.subscribeEvents,
    });
    await adapter.startSession(codexStartSessionInput());
    runtimeStream.emitNotification(tokenUsageNotification(1_000));
    await flushCodexAdapterWork();

    expect(
      adapter.readSessionContextUsage("runtime-live", codexSessionRef().externalSessionId),
    ).toEqual({
      totalTokens: 1_000,
      contextWindow: 200_000,
    });
    expect(
      transports.get("runtime-live")?.calls.filter((call) => call.method === "thread/resume"),
    ).toEqual([]);
  });

  test("reuses an open in flight instead of a second Codex resume", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const request = transport.request.bind(transport);
    const resumeStarted = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let delayed = false;
    transport.request = async (input) => {
      if (input.method === "thread/resume" && !delayed) {
        delayed = true;
        resumeStarted.resolve(undefined);
        await resume.promise;
      }
      return request(input);
    };
    const { adapter } = createHarness({ transportFactory: () => transport });

    const first = adapter.resumeSession(codexSessionRuntimeRef());
    await resumeStarted.promise;
    const second = adapter.resumeSession(codexSessionRuntimeRef());
    await flushCodexAdapterWork();
    resume.resolve(undefined);

    const expected = { externalSessionId: "thread/start-runtime-live" };
    await expect(first).resolves.toMatchObject(expected);
    await expect(second).resolves.toMatchObject(expected);
    expect(transport.calls.filter((call) => call.method === "thread/resume")).toHaveLength(1);
  });

  test("resumes a thread during its import only after the import attaches", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    const ref = codexSessionRef();

    const source = await adapter.openExistingSession(ref);
    let resumed = false;
    const resuming = adapter.resumeSession(ref).then(() => {
      resumed = true;
    });
    await flushCodexAdapterWork();
    expect(resumed).toBe(false);

    await source.attach();
    await resuming;
    expect(transport.calls.filter((call) => call.method === "thread/resume")).toHaveLength(1);
    await adapter.releaseRuntime("runtime-live");
  });

  test("releases the open lock of a thread when its import fails", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const request = transport.request.bind(transport);
    let failResume = true;
    transport.request = async (input) => {
      if (input.method === "thread/resume" && failResume) {
        failResume = false;
        throw new Error("resume failed");
      }
      return request(input);
    };
    const { adapter } = createHarness({ transportFactory: () => transport });

    await expect(adapter.openExistingSession(codexSessionRef())).rejects.toThrow("resume failed");
    await expect(adapter.resumeSession(codexSessionRuntimeRef())).resolves.toMatchObject({
      externalSessionId: "thread/start-runtime-live",
    });
    await adapter.releaseRuntime("runtime-live");
  });

  test("projects usage that arrives after a successful null resume", async () => {
    const runtimeStream = createRuntimeStreamSubscription();
    const { adapter } = createHarness({ subscribeEvents: runtimeStream.subscribeEvents });
    await adapter.resumeSession(codexSessionRuntimeRef());

    expect(
      adapter.readSessionContextUsage("runtime-live", codexSessionRef().externalSessionId),
    ).toBeNull();
    runtimeStream.emitNotification(tokenUsageNotification(2_100));
    await flushCodexAdapterWork();

    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.contextUsage).toEqual({
      totalTokens: 2_100,
      contextWindow: 200_000,
    });
  });

  test("keeps the stream through session release and stops it on runtime release", async () => {
    const unsubscribedRuntimeIds: string[] = [];
    const { adapter } = createHarness({
      subscribeEvents: (runtimeId) => () => {
        unsubscribedRuntimeIds.push(runtimeId);
      },
    });
    await adapter.startSession(codexStartSessionInput());

    await adapter.releaseSession(codexSessionRef());
    expect(unsubscribedRuntimeIds).toEqual([]);
    adapter.releaseRuntime("runtime-live");
    expect(unsubscribedRuntimeIds).toEqual(["runtime-live"]);
  });
});
