import { describe, expect, test } from "bun:test";
import {
  codexRpcError,
  codexSessionRef,
  codexStartSessionInput,
  codexTurnFixture,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
} from "./codex-app-server-adapter.test-harness";
import { CODEX_NEXT_PROMPT_INSTRUCTION } from "./codex-next-prompt";

const THREAD_ID = "thread/start-runtime-live";

const startSession = async (runtimeVersion: string | null = "codex-cli 0.171.0") => {
  const stream = createRuntimeStreamSubscription();
  const harness = createHarness({
    subscribeEvents: stream.subscribeEvents,
    readRuntimeVersion: () => runtimeVersion,
  });
  await harness.adapter.startSession(codexStartSessionInput());
  const transport = harness.transports.get("runtime-live");
  if (!transport) throw new Error("Expected the Codex transport.");
  const turn = async (method: "turn/started" | "turn/completed", id: string) => {
    stream.emitNotification({
      method,
      params: {
        threadId: THREAD_ID,
        turn: codexTurnFixture({
          id,
          status: method === "turn/started" ? "inProgress" : "completed",
          items: [],
        }),
      },
    });
    await flushCodexAdapterWork();
  };
  const samples = () => transport.calls.filter(({ method }) => method === "thread/sample");
  return { adapter: harness.adapter, transport, turn, samples };
};

describe("CodexAppServerAdapter next prompt", () => {
  test("samples the latest finished turn and returns its text", async () => {
    const session = await startSession();
    session.transport.sampleAnswer = async () => ({ text: "Run the tests" });
    await session.turn("turn/started", "turn-1");
    await session.turn("turn/completed", "turn-1");

    expect(await session.adapter.predictNextPrompt(codexSessionRef())).toBe("Run the tests");
    expect(session.samples().map(({ params }) => params)).toEqual([
      {
        threadId: THREAD_ID,
        expectedTurnId: "turn-1",
        prompt: CODEX_NEXT_PROMPT_INSTRUCTION,
        effort: "low",
      },
    ]);
  });

  test("sends no sample while a newer turn runs", async () => {
    const session = await startSession();
    session.transport.sampleAnswer = async () => ({ text: "Run the tests" });
    await session.turn("turn/started", "turn-1");
    await session.turn("turn/completed", "turn-1");
    await session.turn("turn/started", "turn-2");

    expect(await session.adapter.predictNextPrompt(codexSessionRef())).toBeNull();
    expect(session.samples()).toEqual([]);
  });

  test("returns null when Codex gives no text", async () => {
    const session = await startSession();
    session.transport.sampleAnswer = async () => ({ text: null });
    await session.turn("turn/started", "turn-1");
    await session.turn("turn/completed", "turn-1");

    expect(await session.adapter.predictNextPrompt(codexSessionRef())).toBeNull();
  });

  test("sends no sample below the minimum version", async () => {
    const session = await startSession("codex-cli 0.164.9");
    await session.turn("turn/started", "turn-1");
    await session.turn("turn/completed", "turn-1");

    expect(await session.adapter.predictNextPrompt(codexSessionRef())).toBeNull();
    expect(session.samples()).toEqual([]);
  });

  test("fails with the Codex refusal when the version is unknown", async () => {
    const session = await startSession(null);
    session.transport.sampleAnswer = async () => {
      throw codexRpcError("Method not found");
    };
    await session.turn("turn/started", "turn-1");
    await session.turn("turn/completed", "turn-1");

    await expect(session.adapter.predictNextPrompt(codexSessionRef())).rejects.toThrow(
      "Method not found",
    );
    expect(session.samples()).toHaveLength(1);
  });

  test("fails for a session that is not attached", async () => {
    const session = await startSession();

    await expect(
      session.adapter.predictNextPrompt(codexSessionRef("thread-other")),
    ).rejects.toThrow("The Codex session 'thread-other' is not attached");
  });
});
