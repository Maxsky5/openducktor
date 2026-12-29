import { describe, expect, test } from "bun:test";
import {
  codexStartSessionInput,
  codexTurnFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  createTranscriptRecorder,
  flushCodexAdapterWork,
} from "./codex-app-server-adapter.test-harness";

describe("Codex safety buffering", () => {
  test("emits status changes only for the active turn", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { events, onLiveSessionMutation } = createTranscriptRecorder();
    const { adapter, transports } = createHarness(
      { subscribeEvents, onLiveSessionMutation },
      { deferTurnStart: true },
    );
    const emitSafetyBuffering = (turnId: string, showBufferingUi: boolean): void => {
      emitNotification({
        method: "model/safetyBuffering/updated",
        params: {
          threadId: "thread/start-runtime-live",
          turnId,
          model: "gpt-5",
          useCases: ["cyber"],
          reasons: ["policy-check"],
          showBufferingUi,
          fasterModel: null,
        },
      });
    };

    await adapter.startSession(codexStartSessionInput());
    const send = adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
      }),
    );
    await flushCodexAdapterWork();
    emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
      },
    });
    emitSafetyBuffering("turn-live", true);
    emitSafetyBuffering("turn-stale", true);
    emitSafetyBuffering("turn-live", false);
    await flushCodexAdapterWork();

    expect(events.filter((event) => event.type === "session_status")).toEqual([
      {
        type: "session_status",
        externalSessionId: "thread/start-runtime-live",
        timestamp: expect.any(String),
        status: {
          type: "busy",
          message: "Our systems are thinking a bit more about this request before responding.",
        },
        sessionRef: expect.any(Object),
      },
      {
        type: "session_status",
        externalSessionId: "thread/start-runtime-live",
        timestamp: expect.any(String),
        status: { type: "busy", message: null },
        sessionRef: expect.any(Object),
      },
    ]);

    transports.get("runtime-live")?.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-live", items: [], status: "inProgress" }),
    });
    await send;
  });
});
