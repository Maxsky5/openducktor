import { describe, expect, test } from "bun:test";
import { NEXT_PROMPT_INSTRUCTION } from "@openducktor/core";
import { prepareFixture, sessionInput } from "./opencode-v2-live.test-support";
import { model, ref, response } from "./opencode-v2.test-support";

type Fixture = ReturnType<typeof prepareFixture>;
type Prepared = Awaited<ReturnType<Fixture["prepare"]>>;
type FixtureRequest = Fixture["requests"][number];
type GenerateHandler = (request: FixtureRequest) => Response | Promise<Response>;

const generateResponse = (text: string) =>
  response({
    text,
    tokens: { input: 10, output: 4, reasoning: 0, cache: { read: 8, write: 0 } },
    cost: 0.0001,
  });

const generateRequests = (requests: Fixture["requests"]) =>
  requests.filter((request) => request.url.pathname.endsWith("/generate"));

const stalledGenerate = (onStart?: () => void) => {
  const started = Promise.withResolvers<void>();
  const handle: GenerateHandler = (request) => {
    started.resolve();
    return new Promise<Response>((_resolve, reject) => {
      request.signal?.addEventListener("abort", () => reject(request.signal?.reason), {
        once: true,
      });
      onStart?.();
    });
  };
  return { started: started.promise, handle };
};

const withAttachedGenerate = async (
  onGenerate: GenerateHandler,
  run: (ctx: { fixture: Fixture; prepared: Prepared }) => Promise<void>,
) => {
  const fixture = prepareFixture((request) =>
    request.method === "POST" && request.url.pathname === "/api/session/ses_saved/generate"
      ? onGenerate(request)
      : undefined,
  );
  const prepared = await fixture.prepare();
  try {
    await prepared.connection.resumeSession({ ...sessionInput, resumeMode: "reattach" });
    await run({ fixture, prepared });
  } finally {
    await prepared.release();
  }
};

describe("OpenCode V2 next prompt", () => {
  test("generates a transient next prompt for an attached idle session", async () => {
    await withAttachedGenerate(
      () => generateResponse("Run the unit tests"),
      async ({ fixture, prepared }) => {
        expect(await prepared.connection.predictNextPrompt(ref)).toBe("Run the unit tests");
        expect(generateRequests(fixture.requests).map(({ body }) => body)).toEqual([
          { prompt: NEXT_PROMPT_INSTRUCTION },
        ]);
      },
    );
  });

  test("returns null when OpenCode generates empty text", async () => {
    await withAttachedGenerate(
      () => generateResponse(""),
      async ({ prepared }) => {
        expect(await prepared.connection.predictNextPrompt(ref)).toBeNull();
      },
    );
  });

  test("sends no request while a turn runs on the session", async () => {
    await withAttachedGenerate(
      () => generateResponse("Run the unit tests"),
      async ({ fixture, prepared }) => {
        const turnStarted = Promise.withResolvers<void>();
        const forwarding = prepared.startForwarding((signal) => {
          if (signal.type === "session_event" && signal.event.type === "session_status")
            turnStarted.resolve();
        });
        try {
          fixture.channel.push({
            id: "ev-start",
            type: "session.execution.started",
            aggregateID: ref.externalSessionId,
            data: { sessionID: ref.externalSessionId },
          });
          await turnStarted.promise;
          expect(await prepared.connection.predictNextPrompt(ref)).toBeNull();
          expect(generateRequests(fixture.requests)).toEqual([]);
        } finally {
          await prepared.release();
          await forwarding;
        }
      },
    );
  });

  test("sends no request while background work runs for the session", async () => {
    await withAttachedGenerate(
      () => generateResponse("Run the unit tests"),
      async ({ fixture, prepared }) => {
        const backgroundStarted = Promise.withResolvers<void>();
        const forwarding = prepared.startForwarding((signal) => {
          if (signal.type === "background_updated" && signal.tasks.length > 0)
            backgroundStarted.resolve();
        });
        try {
          const assistantMessageID = "msg_bg";
          const sessionID = ref.externalSessionId;
          fixture.channel.push({
            id: "ev-step",
            type: "session.step.started",
            aggregateID: sessionID,
            data: { sessionID, assistantMessageID, agent: "build", model, started: 1 },
          });
          fixture.channel.push({
            id: "ev-tool-start",
            type: "session.tool.input.started",
            aggregateID: sessionID,
            data: { sessionID, assistantMessageID, id: "call_dev", name: "shell" },
          });
          fixture.channel.push({
            id: "ev-tool-call",
            type: "session.tool.called",
            aggregateID: sessionID,
            data: {
              sessionID,
              assistantMessageID,
              id: "call_dev",
              input: { command: "bun dev" },
              executed: false,
            },
          });
          fixture.channel.push({
            id: "ev-tool-done",
            type: "session.tool.success",
            aggregateID: sessionID,
            data: {
              sessionID,
              assistantMessageID,
              id: "call_dev",
              content: [{ type: "text", text: "Moved to the background" }],
              executed: false,
              metadata: { shellID: "sh_dev", status: "running", truncated: false },
            },
          });
          await backgroundStarted.promise;
          expect(await prepared.connection.predictNextPrompt(ref)).toBeNull();
          expect(generateRequests(fixture.requests)).toEqual([]);
        } finally {
          await prepared.release();
          await forwarding;
        }
      },
    );
  });

  test("cancels the HTTP request when the caller aborts", async () => {
    const abort = new AbortController();
    const { handle } = stalledGenerate(() => abort.abort(new Error("Prediction interrupted.")));
    await withAttachedGenerate(handle, async ({ fixture, prepared }) => {
      await expect(prepared.connection.predictNextPrompt(ref, abort.signal)).rejects.toThrow();
      expect(generateRequests(fixture.requests)[0]?.signal?.aborted).toBe(true);
    });
  });

  test("aborts an in-flight prediction when the runtime releases", async () => {
    const { started, handle } = stalledGenerate();
    await withAttachedGenerate(handle, async ({ fixture, prepared }) => {
      const prediction = prepared.connection.predictNextPrompt(ref);
      await started;
      await prepared.release();
      await expect(prediction).rejects.toThrow();
      expect(generateRequests(fixture.requests)[0]?.signal?.aborted).toBe(true);
    });
  });

  test("fails for a session that is not attached", async () => {
    const fixture = prepareFixture();
    const prepared = await fixture.prepare();
    try {
      await expect(
        prepared.connection.predictNextPrompt({ ...ref, externalSessionId: "ses_other" }),
      ).rejects.toThrow("The OpenCode session 'ses_other' is not attached.");
      expect(generateRequests(fixture.requests)).toEqual([]);
    } finally {
      await prepared.release();
    }
  });
});
