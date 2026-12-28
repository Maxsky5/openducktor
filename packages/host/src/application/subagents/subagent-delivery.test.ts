import { expect, spyOn, test } from "bun:test";
import { Effect, Deferred, Fiber } from "effect";
import {
  type AgentSessionLiveRef,
  type JsonValue,
  type SubagentStartReply,
  subagentStartReplySchema,
} from "@openducktor/contracts";
import { messageAcceptedFailure } from "../../ports/agent-session-send-error";
import { setupSubagentTests, timestamp, transcript, request } from "./test-support/coordinator";
import { onTestRunner, runOnTestRunner } from "../../test-support/test-runner";

const fixture = setupSubagentTests();
const run = runOnTestRunner;

test("RPC receipts can precede both live turn starts without losing their relationships", async () => {
  const h = await fixture();
  h.control.rpcFirst = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  expect((await h.get(first.subagentId)).status).toBe("active");
  expect(await run(h.deps.turns.listTurns(child))).toEqual([]);
  const read = await run(h.accept(child));
  h.host.observe([transcript({ ...read, sessionRef: child })]);
  await h.end(child, "Result");
  await h.flush();
  expect((await run(h.deps.turns.listTurns(child)))[0]?.delegation).toEqual({
    runId: first.runId,
    terminal: "succeeded",
  });
  expect((await h.get(first.subagentId)).delivery).toBe("delivered");
  expect(await run(h.deps.turns.listTurns(h.parent))).toEqual([]);
  const result = await run(h.accept(h.notices[0]!));
  h.host.observe([transcript({ ...result, sessionRef: h.parent, submissionId: undefined })]);
  await h.flush();
  expect((await run(h.deps.turns.listTurns(h.parent)))[0]?.delegation).toEqual({
    resultOf: [{ runId: first.runId, subagentId: first.subagentId }],
  });
  expect(h.notices).toHaveLength(1);
});

test.each(["turn end", "new message", "stale queued receipt"])(
  "the parent reads a result before the notice RPC returns (%s)",
  async (scenario) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    if (scenario === "stale queued receipt") h.control.inbox = "result";
    else h.control.rpcFirst = true;
    h.control.beforeNoticeReceipt = async (input) => {
      const read = await run(h.accept(input));
      h.host.observe([transcript({ ...read, sessionRef: h.parent, submissionId: undefined })]);
      if (scenario === "turn end") await h.end(h.parent, "Read the result");
      if (scenario === "new message") {
        const next = await run(h.accept({ ...input, submissionId: "next" }));
        h.host.observe([transcript({ ...next, sessionRef: h.parent, submissionId: undefined })]);
      }
    };
    await h.end(h.child(first.subagentId), "Result");
    await h.flush();
    expect((await h.get(first.subagentId)).delivery).toBe("delivered");
    expect(
      (await run(h.deps.turns.listTurns(h.parent))).filter((row) => row.delegation),
    ).toMatchObject([
      {
        userMessageId: "native-" + h.notices[0]!.submissionId,
        delegation: { resultOf: [{ runId: first.runId, subagentId: first.subagentId }] },
      },
    ]);
    expect(h.host.ownsNotice(h.parent, h.notices[0]!.submissionId!)).toBe(false);
    h.host.observe([{ type: "session_removed", ref: h.parent }]);
    await h.flush();
    expect((await h.get(first.subagentId)).delivery).toBe("delivered");
    expect(h.notices).toHaveLength(1);
  },
);

test.each(["new_turn", "steer"] as const)(
  "a nested parent finishes when the %s RPC outlives its result turn",
  async (delivery) => {
    const h = await fixture();
    const first = await h.start({
      ...request,
      model: {
        runtimeKind: "codex",
        runtimeProfileId: "codex",
        providerId: "openai",
        modelId: "gpt",
      },
    });
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const parent = h.child(first.subagentId);
    const nested = await h.start(request, h.childCaller(first.subagentId));
    if (nested.returned !== "started") throw new Error("Missing nested admission");
    await h.flush();
    if (delivery === "new_turn") await h.end(parent, "Waiting");
    else h.snapshot(parent).activity = "running";
    h.control.inbox = "result";
    h.control.beforeNoticeReceipt = async (input) => {
      if (input.externalSessionId !== parent.externalSessionId) return;
      const read = await run(h.accept(input));
      h.host.observe([transcript({ ...read, sessionRef: parent, submissionId: undefined })]);
      await h.end(parent, "Combined answer");
      delete h.control.inbox;
    };
    await h.end(h.child(nested.subagentId), "Nested");
    await h.flush();
    expect(h.notices[0]?.delivery).toBe(delivery);
    expect(await h.get(first.subagentId)).toMatchObject({
      status: "succeeded",
      preview: "Combined answer",
      delivery: "delivered",
    });
    expect(h.notices.map((input) => input.externalSessionId)).toEqual([
      parent.externalSessionId,
      h.parent.externalSessionId,
    ]);
  },
);

test.each(["defect", "interruption"])(
  "a notice %s before send retires its submission",
  async (failure) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const send = spyOn(h.deps.messages, "sendNotice").mockImplementation(() => {
      if (failure === "defect") throw new Error("Failed before send");
      return Effect.interrupt;
    });
    await h.end(h.child(first.subagentId), "Result");
    await expect(h.flush()).rejects.toThrow();
    expect((await h.get(first.subagentId)).delivery).toBe("failed");
    expect(h.host.ownsNotice(h.parent, send.mock.calls[0]![0].submissionId!)).toBe(false);
  },
);

test("a result stays delivered when the host fails to record the accepted message", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();

  h.control.rpcFirst = true;
  const { sendNotice } = h.deps.messages;
  spyOn(h.deps.messages, "sendNotice").mockImplementation((input, options) =>
    sendNotice(input, options).pipe(
      Effect.map((outcome) => {
        if (outcome.kind !== "accepted") return outcome;
        return {
          kind: "accepted_then_failed" as const,
          error: messageAcceptedFailure(
            input,
            outcome.acceptedMessage,
            "record_message",
          )(new Error("Could not save the receipt.")),
        };
      }),
    ),
  );
  await h.end(h.child(first.subagentId), "Result");
  await h.flush();
  expect((await h.get(first.subagentId)).delivery).toBe("delivered");
  h.upsert(h.parent);
  await h.flush();
  expect(h.notices).toHaveLength(1);
});

test("a broken notice RPC exposes uncertainty and a later read resolves it without a second wake", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  h.control.inbox = "result";
  h.control.beforeNoticeReceipt = async () => {
    throw new Error("Link closed during send");
  };
  await h.end(h.child(first.subagentId), "Result");
  await expect(h.flush()).rejects.toThrow("Link closed during send");
  expect(await h.get(first.subagentId)).toMatchObject({
    delivery: "unknown",
    status: "succeeded",
    deliveryProblem: { reason: expect.stringContaining("interrupted") },
  });
  const result = await run(h.accept(h.notices[0]!));
  h.host.observe([transcript({ ...result, sessionRef: h.parent })]);
  await h.flush();
  expect((await h.get(first.subagentId)).delivery).toBe("delivered");
  expect(h.notices).toHaveLength(1);
});

test("a result left unread in a closed inbox keeps its outcome and accepts a late read", async () => {
  const h = await fixture();
  h.control.inbox = "result";
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(first.subagentId), "Result");
  await h.flush();
  expect((await h.get(first.subagentId)).delivery).toBe("inbox");
  h.host.observe([{ type: "session_removed", ref: h.parent }]);
  h.upsert(h.parent);
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "succeeded",
    delivery: "unknown",
    deliveryProblem: { reason: expect.stringContaining("read") },
  });
  const result = await run(h.accept(h.notices[0]!));
  h.host.observe([transcript({ ...result, sessionRef: h.parent, submissionId: undefined })]);
  await h.flush();
  expect((await h.get(first.subagentId)).delivery).toBe("delivered");
  expect(h.notices).toHaveLength(1);
});

test("sibling outcomes wait through required input and pause, then wake once in completion order", async () => {
  const h = await fixture();
  const first = await h.start(),
    second = await h.start({ ...request, clientRequestId: "second" });
  if (first.returned !== "started" || second.returned !== "started")
    throw new Error("Missing admission");
  await h.flush();
  const parent = h.snapshot(h.parent);
  parent.activity = "waiting_for_question";
  await h.end(h.child(second.subagentId), "Second reply");
  await h.end(h.child(first.subagentId), "First reply");
  await h.flush();
  expect(h.notices).toHaveLength(0);
  h.control.paused = true;
  parent.activity = "running";
  parent.foregroundTurnActive = false;
  h.upsert(h.parent);
  await h.flush();
  expect(h.notices).toHaveLength(0);
  h.control.paused = false;
  h.host.queues.queueChanged(h.parent, false);
  await h.flush();
  expect(h.notices).toHaveLength(1);
  const text = JSON.stringify(h.notices[0]!.parts);
  expect(text.indexOf("Second reply")).toBeLessThan(text.indexOf("First reply"));
  expect(h.notices[0]?.delivery).toBe("new_turn");
  expect(
    (await run(h.deps.turns.listTurns(h.parent)))[0]?.delegation?.resultOf?.map((key) => key.runId),
  ).toEqual([second.runId, first.runId]);
});

test("after a handoff only the new parent session can release a pending result", async () => {
  const h = await fixture();
  const started = await h.start();
  if (started.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  h.control.paused = true;
  await h.end(h.child(started.subagentId), "Done");
  await h.flush();
  const [link] = await run(h.host.list(h.scope));
  const next = { ...h.parent, externalSessionId: "next-parent" };
  h.host.rebind(link!.parent, next);
  h.control.paused = false;
  h.upsert(h.parent);
  await h.flush();
  expect(h.notices).toHaveLength(0);
  h.upsert(next);
  await h.flush();
  expect(h.notices.map((message) => message.externalSessionId)).toEqual(["next-parent"]);
});

test("an unissued steer waits for the live turn change and sends both sorts of notice", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  h.control.missSteer = true;
  const ref = h.sent[0]!;
  h.snapshot(h.parent).activity = "running";
  h.snapshot(ref).pendingQuestions = [
    { requestId: "q", questions: [{ header: "Code", question: "OK?", options: [] }] },
  ];
  h.upsert(ref);
  await h.flush();
  expect(h.notices.map((notice) => notice.delivery)).toEqual(["new_turn"]);
  h.snapshot(h.parent).activity = "running";
  h.snapshot(ref).pendingQuestions = [];
  h.upsert(ref);
  await h.end(ref, "Answer");
  await h.flush();
  expect(h.notices.map((notice) => notice.delivery)).toEqual(["new_turn", "new_turn"]);
  expect((await h.get(first.subagentId)).delivery).toBe("delivered");
});

test("a parent availability failure keeps the outcome and waits for live recovery", async () => {
  const h = await fixture();
  const reply = await h.start();
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const state = h.snapshot(h.parent);
  state.statusUnavailableReason = "Cannot reach the runner.";
  await h.end(h.child(reply.subagentId), "Saved answer");
  await h.flush();
  expect(h.notices).toHaveLength(0);
  expect(h.host.listRuns(h.scope)[0]?.run).toMatchObject({
    status: "succeeded",
    preview: "Saved answer",
    delivery: "pending",
    deliveryProblem: { reason: "Cannot reach the runner." },
  });
  delete state.statusUnavailableReason;
  h.upsert(h.parent);
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect((await h.get(reply.subagentId)).deliveryProblem).toBeUndefined();
});

const inlineResponse = (parent: AgentSessionLiveRef, reply: SubagentStartReply) =>
  transcript({
    type: "assistant_part",
    sessionRef: parent,
    externalSessionId: parent.externalSessionId,
    timestamp,
    part: {
      kind: "tool",
      tool: "odt_start_subagent",
      toolType: "workflow",
      partId: "p",
      messageId: "m",
      callId: "call",
      status: "completed",
      output: JSON.stringify(reply),
    },
  });

test("OpenCode can return multiple wait results in one execute call", async () => {
  const h = await fixture();
  const first = await h.start({
    ...request,
    model: { runtimeKind: "opencode", providerId: "openai", modelId: "luna" },
  });
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const parent = h.child(first.subagentId);
  const caller = h.childCaller(first.subagentId);
  const launch = async (clientRequestId: string) => {
    const sent = Deferred.makeUnsafe<void>();
    h.control.beforeSend = Deferred.succeed(sent, undefined).pipe(Effect.asVoid);
    const wait = h.start({ ...request, clientRequestId, mode: "wait" }, caller);
    await run(Deferred.await(sent));
    await h.flush();
    await h.end(h.sent.at(-1)!, clientRequestId + " answer");
    const reply = subagentStartReplySchema.parse(await wait);
    if (reply.returned !== "completed") throw new Error("Missing inline result");
    return reply;
  };
  const a = await launch("a");
  const b = await launch("b");
  const execute = (ids: string[], output: JsonValue) =>
    transcript({
      type: "assistant_part",
      sessionRef: parent,
      externalSessionId: parent.externalSessionId,
      timestamp,
      part: {
        kind: "tool",
        tool: "execute",
        toolType: "generic",
        partId: "p",
        messageId: "m",
        callId: "call",
        status: "completed",
        metadata: {
          toolCalls: ids.map((clientRequestId) => ({
            tool: "openducktor_odt_start_subagent",
            status: "completed",
            input: { ...request, clientRequestId, mode: "wait" },
          })),
        },
        output: JSON.stringify(output, null, 2),
      },
    });
  h.host.observe([execute(["a"], [{ ...a, result: { ...a.result, answer: "changed" } }, b])]);
  expect((await h.get(a.run.subagentId, caller)).delivery).toBe("sending");
  expect((await h.get(b.run.subagentId, caller)).delivery).toBe("sending");
  h.host.observe([
    execute(["a", "b"], {
      first: { status: "fulfilled", value: a },
      second: { status: "fulfilled", value: b },
    }),
  ]);
  await h.end(parent, "Both results");
  await h.flush();
  expect((await h.get(a.run.subagentId, caller)).delivery).toBe("delivered");
  expect((await h.get(b.run.subagentId, caller)).delivery).toBe("delivered");
  expect((await h.get(first.subagentId)).status).toBe("succeeded");
});

test("a late inline receipt settles the nested parent that processed it", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const parent = h.child(first.subagentId);
  const sent = Deferred.makeUnsafe<void>();
  h.control.beforeSend = Deferred.succeed(sent, undefined).pipe(Effect.asVoid);
  const wait = h.start({ ...request, mode: "wait" }, h.childCaller(first.subagentId));
  await run(Deferred.await(sent));
  await h.flush();
  await h.end(h.sent[1]!, "Inline answer");
  const reply = await wait;
  if (reply.returned !== "completed") throw new Error("Missing result");
  await h.end(parent, "Combined reply");
  await h.flush();
  expect((await h.get(first.subagentId)).status).toBe("waiting");
  h.host.observe([inlineResponse(parent, reply)]);
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "succeeded",
    preview: "Combined reply",
  });
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]?.externalSessionId).toBe("parent");
});

test.each(["before the turn ends", "after the user requests a resend"])(
  "a synchronous result received %s cannot wake the parent again",
  async (when) => {
    const h = await fixture();
    const wait = h.start({ ...request, mode: "wait" });
    await run(Deferred.await(h.firstSend));
    await h.flush();
    const ref = h.sent[0]!;
    await h.end(ref, "Inline answer");
    const reply = subagentStartReplySchema.parse(await wait);
    if (reply.returned !== "completed") throw new Error("No inline result");
    expect(reply.result).toMatchObject({ outcome: "succeeded", answer: "Inline answer" });
    expect(reply.run.delivery).toBe("sending");
    expect(reply.run.preview).toBeUndefined();
    expect(reply.run.promptPreview).toBeUndefined();
    expect(await h.get(reply.run.subagentId)).toMatchObject({
      preview: "Inline answer",
      promptPreview: request.prompt,
    });
    if (when === "after the user requests a resend") {
      h.host.observe([
        transcript({
          type: "session_idle",
          turnOutcome: "completed",
          sessionRef: h.parent,
          externalSessionId: h.parent.externalSessionId,
          timestamp,
        }),
      ]);
      expect((await h.get(reply.run.subagentId)).delivery).toBe("unknown");
      h.control.paused = true;
      await run(h.host.resend({ ...h.scope, ...reply.run }));
      await h.flush();
      expect((await h.get(reply.run.subagentId)).delivery).toBe("pending");
      h.control.paused = false;
    }
    h.host.observe([inlineResponse(h.parent, reply)]);
    h.upsert(h.parent);
    await h.flush();
    expect((await h.get(reply.run.subagentId)).delivery).toBe("delivered");
    expect(h.notices).toHaveLength(0);
  },
);

test("a timeout or caller disconnection leaves eventual delivery with the host", async () => {
  const h = await fixture();
  const result = await h.start({ ...request, mode: "wait", timeoutMs: 1 });
  expect(result.returned).toBe("timeout");
  await h.flush();
  const started = Deferred.makeUnsafe<void>();
  h.control.beforeStart = Deferred.succeed(started, undefined).pipe(Effect.asVoid);
  const waiting = Effect.runFork(
    onTestRunner(
      h.host.tools.odt_start_subagent(h.caller, {
        ...request,
        clientRequestId: "waiter",
        mode: "wait",
      }),
    ),
  );
  await run(Deferred.await(started));
  await run(Fiber.interrupt(waiting));
  await h.flush();
  expect(h.sent).toHaveLength(2);
  for (const send of h.sent) await h.end(send, "Later reply");
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(h.host.listRuns(h.scope).every((entry) => entry.run.delivery === "delivered")).toBe(true);
});

test.each(["session_removed", "session_finished"] as const)(
  "%s ends a delegating session even while it waits on a child",
  async (close) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const ref = h.child(first.subagentId);
    await h.start(request, h.childCaller(first.subagentId));
    await h.flush();
    if (close === "session_removed") {
      await h.end(ref, "Waiting");
      h.host.observe([{ type: close, ref }]);
    } else {
      h.host.observe([
        transcript({
          type: close,
          message: "Closed",
          sessionRef: ref,
          externalSessionId: ref.externalSessionId,
          timestamp,
        }),
      ]);
    }
    await h.flush();
    expect(await h.get(first.subagentId)).toMatchObject({
      status: close === "session_removed" ? "failed" : "cancelled",
      delivery: "delivered",
    });
    expect(h.notices).toHaveLength(1);
  },
);

test("a delayed root completion cannot close an inline result on the next turn", async () => {
  const h = await fixture();
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const parentInput = { ...h.sent[0]!, ...h.parent };
  const a = await run(h.accept({ ...parentInput, submissionId: "a" }));
  const b = await run(h.accept({ ...parentInput, submissionId: "b" }));
  const firstEnd = transcript({
    type: "session_turn_finished",
    sessionRef: h.parent,
    externalSessionId: h.parent.externalSessionId,
    timestamp,
    completionId: "first",
    messageIds: [a.messageId],
    turnOutcome: "completed",
  });
  h.host.observe([
    transcript({ ...a, sessionRef: h.parent }),
    firstEnd,
    transcript({ ...b, sessionRef: h.parent }),
  ]);
  await h.end(h.sent[0]!, "Inline answer");
  const reply = await wait;
  if (reply.returned !== "completed") throw new Error("Missing inline result");
  h.host.observe([firstEnd]);
  expect((await h.get(reply.run.subagentId)).delivery).toBe("sending");
  h.host.observe([inlineResponse(h.parent, reply)]);
  await h.flush();
  expect(
    (await run(h.deps.turns.listTurns(h.parent))).find((row) => row.userMessageId === b.messageId)
      ?.delegation?.resultOf?.[0]?.runId,
  ).toBe(reply.run.runId);
});

test("nested delegation holds the enclosing run until the child result turn completes", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(first.subagentId);
  const caller = h.childCaller(first.subagentId);
  const nested = await h.start(request, caller);
  if (nested.returned !== "started") throw new Error("Missing nested admission");
  await h.flush();
  await expect(h.get(nested.subagentId)).rejects.toThrow("direct parent");
  await h.end(child, "Waiting");
  await h.flush();
  expect((await h.get(first.subagentId)).waitingFor).toContain("descendants");
  await h.end(h.child(nested.subagentId), "Nested");
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]!.externalSessionId).toBe(child.externalSessionId);
  expect((await h.get(first.subagentId)).runId).toBe(first.runId);
  await h.end(child, "Combined answer");
  await h.flush();
  expect(h.notices).toHaveLength(2);
  expect((await h.get(first.subagentId)).preview).toBe("Combined answer");
});

test("a lost result receipt does not wake twice and late evidence cancels the offered resend", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const reply = await h.start();
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(reply.subagentId), "Delivered?");
  await h.flush();
  h.upsert(h.parent);
  await h.flush();
  expect(await h.get(reply.subagentId)).toMatchObject({ status: "succeeded", delivery: "unknown" });
  expect(h.notices).toHaveLength(1);
  const id = h.notices[0]!.submissionId!;
  expect(h.host.ownsNotice(h.parent, id)).toBe(true);
  expect(h.host.ownsNotice(h.child(reply.subagentId), id)).toBe(false);
  const accepted = await run(h.accept(h.notices[0]!));
  h.host.observe([transcript({ ...accepted, sessionRef: h.parent })]);
  expect(h.host.ownsNotice(h.parent, id)).toBe(false);
  await expect(run(h.host.resend({ ...h.scope, ...reply }))).rejects.toThrow("uncertain");
  expect((await h.get(reply.subagentId)).delivery).toBe("delivered");
  expect(h.notices).toHaveLength(1);
});

test("manual resend only includes the chosen run from an uncertain batch", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const first = await h.start(),
    second = await h.start({ ...request, clientRequestId: "second" });
  if (first.returned !== "started" || second.returned !== "started")
    throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(second.subagentId), "B");
  await h.end(h.child(first.subagentId), "A");
  await h.flush();
  h.control.noticeUnknown = false;
  await run(h.host.resend({ ...h.scope, ...second }));
  await h.flush();
  expect(h.notices).toHaveLength(2);
  expect(JSON.stringify(h.notices[1])).toContain(second.runId);
  expect(JSON.stringify(h.notices[1])).not.toContain(first.runId);
  expect((await h.get(first.subagentId)).delivery).toBe("unknown");
});
