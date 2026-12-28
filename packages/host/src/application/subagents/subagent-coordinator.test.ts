import { odtStructuredToolResult, SESSION_MESSAGE_MAX_LENGTH } from "@openducktor/contracts";
import { expect, mock, test } from "bun:test";
import { Effect, Deferred } from "effect";
import { createSqliteRuntimeHandoffStore } from "../../adapters/sqlite/sqlite-runtime-handoffs";
import { HostValidationError } from "../../effect/host-errors";
import { createSubagentCoordinator } from "./subagent-coordinator";
import {
  recoverWithTurnReads,
  setupSubagentTests,
  timestamp,
  transcript,
  request,
} from "./test-support/coordinator";
import { runOnTestRunner } from "../../test-support/test-runner";

const fixture = setupSubagentTests();
const run = runOnTestRunner;

test("one receipt starts a separate Claude session before sending a literal prompt and survives restart", async () => {
  const h = await fixture();
  const [a, b] = await Promise.all([h.start(), h.start({ ...request, mode: "wait" })]);
  if (a.returned !== "started" || b.returned !== "replayed") throw new Error("Missing admission");
  expect(b.run.runId).toBe(a.runId);
  expect(h.host.listRuns(h.scope)[0]?.run.clientRequestId).toBe(request.clientRequestId);
  expect(h.published.find((e) => e.type === "subagent_run_changed")?.run.clientRequestId).toBe(
    request.clientRequestId,
  );
  expect(b.run).not.toHaveProperty("clientRequestId");
  await h.flush();
  expect(h.launches).toHaveLength(1);
  expect(h.launches[0]).toMatchObject({
    runtimeKind: "claude",
    runtimeProfileId: "team",
    workingDirectory: "/repo",
    delegation: { parent: h.parent },
  });
  expect(h.launches[0]!.systemPrompt).not.toContain("private instructions");
  expect(await run(h.host.list(h.scope))).toMatchObject([
    {
      child: { kind: "workspace_session", sessionId: a.subagentId },
      record: {
        roleSnapshot: null,
        manualTitle: request.title,
        generatedTitle: null,
        selectedModel: request.model,
        runtimeProfileId: "team",
      },
    },
  ]);
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0]).toMatchObject({
    parts: [{ kind: "text", text: request.prompt }],
    resolvedQuestionRequestIds: [],
  });
  await expect(h.start({ ...request, prompt: "changed" })).rejects.toThrow("fresh clientRequestId");
  const completedAt = "2026-03-01T00:00:02.500Z";
  await h.end(h.child(a.subagentId), "Findings", "opus-served", completedAt);
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]).toMatchObject({
    delivery: "new_turn",
    externalSessionId: "parent",
    resolvedQuestionRequestIds: [],
  });
  expect(JSON.stringify(h.notices)).toContain("Findings");
  const live = await h.get(a.subagentId);
  expect(Date.parse(live.endedAt!) - Date.parse(live.startedAt)).toBe(2500);
  expect(live).toMatchObject({
    status: "succeeded",
    delivery: "delivered",
    model: request.model,
    executedModel: "opus-served",
    promptPreview: request.prompt,
    promptMessageId: "native-" + a.runId,
  });
  const restarted = createSubagentCoordinator(h.deps);
  const replay = await run(restarted.tools.odt_start_subagent(h.caller, request));
  expect(replay).toMatchObject({
    returned: "replayed",
    run: {
      subagentId: a.subagentId,
      runId: a.runId,
      status: "succeeded",
      delivery: "delivered",
      promptPreview: request.prompt,
      preview: "Findings",
      executedModel: "opus-served",
    },
  });
  if (replay.returned !== "replayed") throw new Error("Missing replay");
  expect(Date.parse(replay.run.startedAt)).toBe(Date.parse(live.startedAt));
  expect(Date.parse(replay.run.endedAt!)).toBe(Date.parse(live.endedAt!));
  const projected = await run(restarted.project(h.parent, h.history.get("parent")!));
  expect(projected[0]?.subagentRuns?.[0]).toMatchObject({
    preview: "Findings",
    executedModel: "opus-served",
    promptPreview: request.prompt,
    promptMessageId: "native-" + a.runId,
  });
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(h.sent).toHaveLength(1);
});

test("a delegated session in the wrong checkout stops before the first prompt or saved link", async () => {
  const h = await fixture();
  h.control.startedDirectory = "/other";
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  expect(h.stopped).toEqual([first.subagentId + "-native"]);
  expect(h.sent).toHaveLength(0);
  expect(await run(h.host.list(h.scope))).toEqual([]);
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "failed",
    problem: { reason: expect.stringContaining("checkout") },
  });
});

test("a follow-up keeps its own model and run in the same session after restart", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(first.subagentId);
  await h.end(child, "First result");
  await h.flush();
  const next = { providerId: "claude", modelId: "haiku" };
  const followUp = await run(
    h.accept(
      {
        ...h.sent[0]!,
        submissionId: "again",
        parts: [{ kind: "text", text: "Check again." }],
      },
      next,
    ),
  );
  h.host.observe([transcript({ ...followUp, sessionRef: child })]);
  await h.end(child, "Second result");
  await h.flush();
  const live = await h.get(first.subagentId);
  expect(live.runId).not.toBe(first.runId);
  expect(live.model).toEqual({ ...request.model, ...next });
  const published = h.published.length;
  const restored = createSubagentCoordinator(h.deps);
  const get = (runId: string) =>
    run(restored.tools.odt_get_subagent(h.caller, { subagentId: first.subagentId, runId }));
  expect(await get(first.runId)).toMatchObject({
    session: live.session,
    model: request.model,
    preview: "First result",
  });
  expect(await get(live.runId)).toMatchObject({
    session: live.session,
    title: request.title,
    model: live.model,
    promptPreview: "Check again.",
    preview: "Second result",
    delivery: "delivered",
  });
  await h.flush();
  expect(restored.listRuns(h.scope)).toEqual([]);
  expect(h.published).toHaveLength(published);
  expect(h.notices).toHaveLength(2);
});

test.each(["parent", "child", "inspection", "replay"] as const)(
  "a cold %s read reconstructs the run from one turn list per member",
  async (source) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const child = h.child(first.subagentId);
    await h.end(child, "Verified reply");
    await h.flush();

    const { recovered, expectTurnReads } = recoverWithTurnReads(h.deps);
    const read = async () => {
      if (source === "inspection") return run(recovered.tools.odt_get_subagent(h.caller, first));
      if (source === "replay") {
        const replay = await run(recovered.tools.odt_start_subagent(h.caller, request));
        if (replay.returned !== "replayed") throw new Error("Missing replay");
        return replay.run;
      }
      const ref = source === "parent" ? h.parent : child;
      const [message] = await run(recovered.project(ref, h.history.get(ref.externalSessionId)!));
      if (source === "parent") return message?.subagentRuns?.[0];
      return message?.role === "user" ? message.delegatedRun : undefined;
    };
    expect(await read()).toMatchObject({
      runId: first.runId,
      preview: "Verified reply",
      delivery: "delivered",
    });
    expectTurnReads(h.parent, child);
    expect(h.notices).toHaveLength(1);
  },
);

test("recovered siblings keep their last matching row and need no more link reads", async () => {
  const h = await fixture();
  for (const id of ["one", "two"]) {
    const start = await h.start({ ...request, clientRequestId: id });
    if (start.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    await h.end(h.child(start.subagentId), id);
    await h.flush();
  }

  const listSubagents = mock(h.deps.store.listSubagents);
  const recovered = createSubagentCoordinator({
    ...h.deps,
    store: { ...h.deps.store, listSubagents },
  });
  const later = "2026-03-01T00:00:01Z";
  const history = [timestamp, later, timestamp, later].map((time, index) => ({
    messageId: String(index),
    role: "assistant" as const,
    timestamp: time,
    text: "",
    parts: [],
  }));
  const projected = await run(recovered.project(h.parent, history));
  expect(projected.map((entry) => entry.subagentRuns?.length ?? 0)).toEqual([0, 0, 2, 0]);
  const reviews = projected[2]!.subagentRuns!;
  expect(reviews.map(({ preview }) => preview).sort()).toEqual(["one", "two"]);
  listSubagents.mockClear();
  for (const { subagentId, runId, preview } of reviews) {
    const status = await run(recovered.tools.odt_get_subagent(h.caller, { subagentId, runId }));
    expect(status.preview).toBe(preview);
  }
  expect(listSubagents).not.toHaveBeenCalled();
  expect(h.notices).toHaveLength(2);
});

test("reopening just the child attaches run facts only to its verified prompt", async () => {
  const h = await fixture();
  const result = await h.start();
  if (result.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(result.subagentId);
  await h.end(child, "Done", "reported");
  await h.flush();
  const restarted = createSubagentCoordinator(h.deps);
  const history = h.history.get(child.externalSessionId)!;
  const [user, reply] = await run(restarted.project(child, history));
  expect(user).toMatchObject({
    role: "user",
    delegatedRun: {
      runId: result.runId,
      executedModel: "reported",
      status: "succeeded",
      preview: "Done",
      delivery: "delivered",
    },
  });
  expect(user).not.toHaveProperty("subagentRuns");
  expect(reply).not.toHaveProperty("delegatedRun");
  const [mismatch] = await run(
    restarted.project(
      child,
      history.map((message) => ({ ...message, text: "different" })),
    ),
  );
  expect(mismatch).not.toHaveProperty("delegatedRun");
  expect(restarted.listRuns(h.scope)).toEqual([]);
  expect(h.notices).toHaveLength(1);
});

test("deduplicates equivalent target spelling and rejects a different provider or variant", async () => {
  const h = await fixture();
  const first = await h.start({
    ...request,
    model: { modelId: "opus", providerId: "claude", runtimeKind: "claude" },
  });
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const exact = { ...request.model, runtimeProfileId: "claude" };
  expect(await h.start({ ...request, model: exact })).toMatchObject({
    returned: "replayed",
    run: { runId: first.runId, subagentId: first.subagentId },
  });
  for (const change of [
    { variant: "high" },
    { runtimeProfileId: "other" },
    { providerId: "gateway" },
  ]) {
    await expect(h.start({ ...request, model: { ...exact, ...change } })).rejects.toThrow(
      "fresh clientRequestId",
    );
  }
  expect(h.launches).toHaveLength(1);
});

test("a runtime that closes with the first prompt unread reports failure", async () => {
  const h = await fixture();
  h.control.inbox = "prompt";
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  h.host.observe([{ type: "session_removed", ref: h.child(first.subagentId) }]);
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "failed",
    problem: { reason: expect.stringContaining("closed") },
  });
  expect(h.notices).toHaveLength(1);
});

test.each(["after inspection", "during cold recovery"])(
  "a receipt saved %s prevents a manual resend",
  async (timing) => {
    const h = await fixture();
    h.control.noticeUnknown = true;
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    await h.end(h.sent[0]!, "Done");
    await h.flush();

    const saveReceipt = Effect.gen(function* () {
      const receipt = yield* h.accept(h.notices[0]!);
      yield* h.deps.turns.relateTurn(
        { ...h.parent, userMessageId: receipt.messageId },
        { resultOf: [{ runId: first.runId, subagentId: first.subagentId }] },
      );
    }).pipe(Effect.orDie);
    const restored = createSubagentCoordinator({
      ...h.deps,
      readHistory: (ref) =>
        h.deps
          .readHistory(ref)
          .pipe(Effect.tap(() => (timing === "during cold recovery" ? saveReceipt : Effect.void))),
    });
    const read = () => run(restored.tools.odt_get_subagent(h.caller, first));
    if (timing === "after inspection") {
      expect((await read()).delivery).toBe("unknown");
      await run(saveReceipt);
    }
    await expect(run(restored.resend({ ...h.scope, ...first }))).rejects.toThrow("uncertain");
    expect((await read()).delivery).toBe("delivered");
    await h.flush();
    expect(h.notices).toHaveLength(1);
  },
);

test("a paused resend rechecks saved receipts and batches the remainder in completion order", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const one = await h.start();
  const two = await h.start({ ...request, clientRequestId: "two" });
  const three = await h.start({ ...request, clientRequestId: "three" });
  if (one.returned !== "started" || two.returned !== "started" || three.returned !== "started")
    throw new Error("Missing admission");
  await h.flush();
  await h.end(h.sent[1]!, "Second");
  await h.end(h.sent[0]!, "First", undefined, "2026-03-01T00:00:02Z");
  await h.end(h.sent[2]!, "Third", undefined, "2026-03-01T00:00:03Z");
  await h.flush();
  const restored = createSubagentCoordinator(h.deps);
  h.control.paused = true;
  for (const reply of [one, two, three]) await run(restored.resend({ ...h.scope, ...reply }));
  await h.flush();
  const receipt = await run(h.accept(h.notices[0]!));
  await run(
    h.deps.turns.relateTurn(
      { ...h.parent, userMessageId: receipt.messageId },
      {
        resultOf: [{ runId: three.runId, subagentId: three.subagentId }],
      },
    ),
  );
  h.control.paused = false;
  h.control.noticeUnknown = false;
  restored.queues.queueChanged(h.parent, false);
  await h.flush();
  expect(h.notices).toHaveLength(2);
  const batch = JSON.stringify(h.notices[1]!.parts);
  expect(batch).not.toContain(three.runId);
  expect(batch).toContain(two.runId);
  expect(batch.indexOf(two.runId)).toBeLessThan(batch.indexOf(one.runId));
});

test("a replay can recover the prompt before the run relationship was journaled", async () => {
  const h = await fixture();
  h.control.rpcFirst = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await run(h.accept(h.sent[0]!));
  const restored = createSubagentCoordinator(h.deps);
  expect(await run(restored.tools.odt_start_subagent(h.caller, request))).toMatchObject({
    returned: "replayed",
    run: { runId: first.runId, status: "unconfirmed", promptPreview: request.prompt },
  });
  expect(h.sent).toHaveLength(1);
});

test("handoff and restart preserve receipts from the earlier parent turn", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(first.subagentId), "Delivered before the handoff");
  await h.flush();
  const handoffs = createSqliteRuntimeHandoffStore(h.db.contextProvider);
  const model = {
    runtimeKind: "claude",
    runtimeProfileId: "team",
    providerId: "claude",
    modelId: "opus",
  } as const;
  const to = {
    runtimeKind: model.runtimeKind,
    runtimeProfileId: model.runtimeProfileId,
    externalSessionId: "next-parent",
    workingDirectory: h.db.repoPath,
  };
  await run(
    handoffs.commit({
      chat: { workspaceId: h.db.workspaceId, kind: "workspace_session", sessionId: "parent" },
      model,
      acceptedAt: Date.now(),
      contextPrefix: null,
      link: {
        runnerId: h.scope.runnerId,
        from: h.parent,
        to,
        firstMessageId: "next",
        partialHistory: false,
      },
    }),
  );
  const owner = { ...h.caller.owner, ...to };
  const restarted = createSubagentCoordinator(h.deps);
  const reply = await run(restarted.tools.odt_start_subagent({ ...h.caller, owner }, request));
  expect(reply).toMatchObject({
    returned: "replayed",
    run: { runId: first.runId, delivery: "delivered" },
  });
  await expect(run(restarted.resend({ ...h.scope, ...first }))).rejects.toThrow("uncertain");
  await h.flush();
  expect(h.notices).toHaveLength(1);
});

test("a child handoff uses the destination profile even when live references omit the default", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const source = h.child(first.subagentId);
  await h.end(source, "First result");
  await h.flush();

  const [link] = await run(h.host.list(h.scope));
  const destination = { ...h.parent, externalSessionId: "next-child" };
  await run(h.host.prepareHandoff(link!.child, source, destination));
  const model = {
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    providerId: "codex",
    modelId: "gpt",
  } as const;
  const accepted = await run(
    h.accept(
      {
        ...h.sent[0]!,
        ...destination,
        submissionId: "follow-up",
        parts: [{ kind: "text", text: "Check again." }],
      },
      model,
    ),
  );
  const { runtimeProfileId: _, ...sessionRef } = destination;
  h.host.observe([transcript({ ...accepted, sessionRef })]);
  await h.flush();
  const latest = await h.get(first.subagentId);
  expect(latest.runId).not.toBe(first.runId);
  expect(latest.model).toEqual(model);
  expect(h.host.listRuns(h.scope).map(({ run }) => run.model.runtimeProfileId)).toEqual([
    "team",
    "codex",
  ]);
});

test.each(["failed", "interrupted"] as const)(
  "recovery keeps the last reported model of a %s run without claiming a final reply",
  async (outcome) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const child = h.child(first.subagentId);
    await h.end(child, "Partial", "served", timestamp, outcome);
    await h.flush();
    const event = await run(h.accept({ ...h.sent[0]!, submissionId: "follow" }));
    h.host.observe([transcript({ ...event, sessionRef: child })]);
    await h.end(child, "Later", "other-model");
    await h.flush();
    const history = h.history.get(child.externalSessionId)!;
    history.splice(1, 0, {
      role: "assistant",
      messageId: "earlier",
      timestamp,
      text: "",
      parts: [],
      reportedModelId: "earlier-model",
    });
    const read = () =>
      run(createSubagentCoordinator(h.deps).tools.odt_get_subagent(h.caller, first));
    const restored = await read();
    expect(restored.status).toBe(outcome === "failed" ? "failed" : "cancelled");
    expect(restored.executedModel).toBe("served");
    expect(restored.preview).toBeUndefined();
    history[0] = { ...history[0]!, text: "Unverified" };
    expect((await read()).executedModel).toBeUndefined();
  },
);

test("selected models on assistant messages do not establish which model ran", async () => {
  const h = await fixture();
  const started = await h.start();
  if (started.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(started.subagentId);
  await h.end(child, "Done");
  await h.flush();
  expect((await h.get(started.subagentId)).executedModel).toBeUndefined();
  const restarted = createSubagentCoordinator(h.deps);
  const projected = await run(restarted.project(h.parent, h.history.get("parent")!));
  expect(projected[0]?.subagentRuns?.[0]?.executedModel).toBeUndefined();
});

test("a lost prompt receipt holds follow-ups and a late acceptance settles the original run", async () => {
  const h = await fixture();
  h.control.unknown = true;
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const reply = await wait;
  if (reply.returned !== "uncertain") throw new Error("Missing uncertainty");
  expect(reply.run.status).toBe("delivery_unknown");
  expect((await h.start()).returned).toBe("replayed");
  expect(h.sent).toHaveLength(1);
  const input = h.sent[0]!;
  const accepted = await run(h.accept(input));
  h.host.observe([transcript({ ...accepted, sessionRef: input })]);
  await h.end(input, "Recovered");
  await h.flush();
  expect(await h.get(reply.run.subagentId)).toMatchObject({
    runId: reply.run.runId,
    status: "succeeded",
    delivery: "delivered",
  });
  expect(h.notices).toHaveLength(1);
});

test("a lost status stays unconfirmed until live evidence and a failed turn returns its cause", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const ref = h.child(first.subagentId);
  const snapshot = h.snapshot(ref);
  snapshot.statusUnavailableReason = "Cannot read status.";
  h.upsert(ref);
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "unconfirmed",
    problem: { reason: snapshot.statusUnavailableReason },
  });
  delete snapshot.statusUnavailableReason;
  h.upsert(ref);
  expect(await h.get(first.subagentId)).toMatchObject({ status: "active" });
  const base = { timestamp, sessionRef: ref, externalSessionId: ref.externalSessionId };
  h.host.observe([
    transcript({ ...base, type: "turn_error", message: "Gateway refused the turn." }),
    transcript({
      ...base,
      type: "session_turn_finished",
      completionId: "done",
      messageIds: ["native-" + first.runId],
      turnOutcome: "failed",
    }),
  ]);
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "failed",
    problem: { reason: "Gateway refused the turn." },
  });
  expect(h.notices).toHaveLength(1);
  expect(JSON.stringify(h.notices)).toContain("Gateway refused the turn.");
});

test("a runtime fault fits in a wait and a replay without losing the full reason", async () => {
  const h = await fixture();
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const child = h.sent[0]!;
  const reason = "Connection lost. " + "🦆".repeat(3000);
  h.snapshot(child).statusUnavailableReason = reason;
  h.upsert(child);
  const first = await wait;
  if (first.returned !== "uncertain") throw new Error("Missing runtime fault");
  for (const reply of [first, await h.start()]) {
    if (reply.returned === "started") throw new Error("Repeated launch");
    expect(reply.run.status).toBe("unconfirmed");
    expect(reply.run.problem?.correction).toContain("odt_get_subagent");
    expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(reply)))).toBeLessThanOrEqual(
      4096,
    );
  }
  expect((await h.get(first.run.subagentId)).problem?.reason).toBe(reason);
  expect(h.sent).toHaveLength(1);
});

test("a long model rejection returns a bounded correction during a synchronous launch", async () => {
  const h = await fixture();
  h.control.beforeStart = Effect.fail(
    new HostValidationError({
      field: "model",
      message: "Unavailable " + "🦆".repeat(4000),
    }),
  );
  const wait = h.start({ ...request, mode: "wait" });
  expect((await h.start()).returned).toBe("replayed");
  await h.flush();
  const reply = await wait;
  expect(reply).toMatchObject({
    returned: "completed",
    run: { status: "failed" },
    result: { outcome: "failed" },
  });
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(reply)))).toBeLessThanOrEqual(
    4096,
  );
  expect(JSON.stringify(reply)).toContain("model");
});

test("a wait that cannot return an exact ID fails before admission, and an asynchronous launch keeps the ID", async () => {
  const h = await fixture();
  const model = { ...request.model, modelId: "🦆".repeat(2200) };
  await expect(h.start({ ...request, model, mode: "wait" })).rejects.toThrow("asynchronously");
  expect(h.launches).toHaveLength(0);
  const first = await h.start({ ...request, model });
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  expect(h.launches[0]?.model?.modelId).toBe(model.modelId);
  const replay = await run(
    Effect.flip(h.host.tools.odt_start_subagent(h.caller, { ...request, model })),
  );
  expect(replay.message).toContain(first.subagentId);
  expect(replay.message).toContain(first.runId);
  expect(replay.message).toContain("active");
  expect(replay.message).toContain("odt_get_subagent");
  expect(h.launches).toHaveLength(1);
});

test.each(["title", "model"] as const)(
  "an oversized %s keeps a failed async launch inspectable on replay",
  async (field) => {
    const h = await fixture();
    const large = "🦆".repeat(2200);
    const input = {
      ...request,
      ...(field === "title" ? { title: large } : { model: { ...request.model, modelId: large } }),
    };
    h.control.beforeStart = Effect.fail(
      new HostValidationError({ field: "model", message: "Disabled model." }),
    );
    const first = await h.start(input);
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const replay = await run(Effect.flip(h.host.tools.odt_start_subagent(h.caller, input)));
    expect(replay).toBeInstanceOf(HostValidationError);
    expect(replay.message).toContain("odt_get_subagent");
    expect(replay.message).toContain(first.subagentId);
    expect(replay.message).toContain(first.runId);
    expect(
      Buffer.byteLength(JSON.stringify(odtStructuredToolResult({ message: replay.message }))),
    ).toBeLessThanOrEqual(4096);
    expect(await h.get(first.subagentId)).toMatchObject({
      status: "failed",
      runId: first.runId,
      title: input.title,
      model: input.model,
    });
    expect(h.notices).toHaveLength(1);
  },
);

test("a linked first prompt failure fits on wait and replay and keeps the full reason for inspection", async () => {
  const h = await fixture();
  const message = "Model request rejected. " + "🦆".repeat(4000);
  h.control.beforeSend = Effect.fail(new HostValidationError({ field: "prompt", message }));
  const wait = h.start({ ...request, mode: "wait" });
  await h.start();
  await h.flush();
  const first = await wait;
  if (first.returned !== "completed") throw new Error("Missing inline failure");
  expect(first.run.session).toBeDefined();
  if (first.result.outcome !== "failed") throw new Error("Missing failure details");
  expect(first.result.problem.correction).toContain("odt_get_subagent");
  expect((await h.get(first.run.subagentId)).problem?.reason).toContain(message);
  for (const reply of [first, await h.start()]) {
    expect(reply).toMatchObject({ run: { status: "failed", session: first.run.session } });
    expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(reply)))).toBeLessThanOrEqual(
      4096,
    );
  }
  expect(h.notices).toHaveLength(0);
});

test("a link that takes a failure over the wait limit leaves one asynchronous delivery", async () => {
  const h = await fixture();
  const input = { ...request, title: "x".repeat(520) };
  h.control.beforeSend = Effect.fail(
    new HostValidationError({
      field: "model",
      message: "Model disabled. " + "🦆".repeat(4000),
    }),
  );
  const wait = run(
    Effect.flip(h.host.tools.odt_start_subagent(h.caller, { ...input, mode: "wait" })),
  );
  const replay = await h.start(input);
  if (replay.returned !== "replayed") throw new Error("Missing admission");
  await h.flush();
  const error = await wait;
  expect(error).toBeInstanceOf(HostValidationError);
  expect(error.message).toContain(replay.run.subagentId);
  expect(error.message).toContain(replay.run.runId);
  await h.flush();
  expect(await h.get(replay.run.subagentId)).toMatchObject({
    status: "failed",
    delivery: "delivered",
  });
  expect(h.notices).toHaveLength(1);
});

test("a launch error larger than a parent message still wakes the parent with a reference", async () => {
  const h = await fixture();
  const message = "Model unavailable. " + "x".repeat(SESSION_MESSAGE_MAX_LENGTH);
  h.control.beforeStart = Effect.fail(new HostValidationError({ field: "model", message }));
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  expect(h.notices).toHaveLength(1);
  const notice = JSON.stringify(h.notices[0]);
  expect(notice).toContain("odt_get_subagent");
  expect(notice).toContain(first.runId);
  expect((await h.get(first.subagentId)).problem?.reason).toBe(message);
});

test("live and recovered previews mark a cut reply without splitting a character", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const prefix = "A".repeat(498);
  const answer = prefix + "🦆 and more";
  await h.end(h.child(first.subagentId), answer);
  await h.flush();
  expect(JSON.stringify(h.notices)).toContain(answer);
  expect((await h.get(first.subagentId)).preview).toBe(prefix + "…");
  const recovered = createSubagentCoordinator(h.deps);
  const after = await run(recovered.tools.odt_get_subagent(h.caller, first));
  expect(after.preview).toBe(prefix + "…");
});

test("continuing a restored turn delivers its result on the original run", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const ref = h.child(first.subagentId);
  const restored = createSubagentCoordinator(h.deps);
  await run(restored.prepareSubagent(ref));
  const status = () => run(restored.tools.odt_get_subagent(h.caller, first));
  expect((await status()).status).toBe("unconfirmed");
  restored.onInputIssued(ref, "continuation");
  const base = { sessionRef: ref, externalSessionId: ref.externalSessionId, timestamp };
  restored.observe([
    transcript({ ...base, type: "assistant_message", messageId: "reply", message: "Ready" }),
    transcript({ ...base, type: "session_idle", turnOutcome: "completed" }),
  ]);
  await h.flush();
  expect(await status()).toMatchObject({
    runId: first.runId,
    status: "succeeded",
    preview: "Ready",
  });
  expect(h.notices).toHaveLength(1);
  expect(await run(h.deps.turns.listTurns(ref))).toMatchObject([
    { end: { finalMessageId: "reply" }, delegation: { runId: first.runId, terminal: "succeeded" } },
  ]);
});

test("a replay bounds an optional preview without limiting the inline answer", async () => {
  const h = await fixture();
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const answer = "\u0001".repeat(1600);
  await h.end(h.sent[0]!, answer);
  const first = await wait;
  expect(first).toMatchObject({ returned: "completed", result: { outcome: "succeeded", answer } });
  const replay = await h.start();
  expect(replay).toMatchObject({ returned: "replayed", run: { status: "succeeded" } });
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(replay)))).toBeLessThanOrEqual(
    4096,
  );
});

test("a successful run with a long delivery problem has a bounded replay", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const reason = "Offline. " + "🦆".repeat(2000);
  h.snapshot(h.parent).statusUnavailableReason = reason;
  await h.end(h.sent[0]!, "Done");
  await h.flush();
  delete h.snapshot(h.parent).statusUnavailableReason;
  const replay = await h.start();
  if (replay.returned !== "replayed") throw new Error("Missing replay");
  expect(replay.run.status).toBe("succeeded");
  expect(replay.run.deliveryProblem?.correction).toContain("odt_get_subagent");
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(replay)))).toBeLessThanOrEqual(
    4096,
  );
  expect((await h.get(first.subagentId)).deliveryProblem?.reason).toBe(reason);
});

test("a long delivery problem does not hide the original failure on replay", async () => {
  const h = await fixture();
  const reason = "Connection lost. " + "\u0001".repeat(3000);
  h.control.beforeStart = Effect.suspend(() => {
    h.snapshot(h.parent).statusUnavailableReason = reason;
    return new HostValidationError({ field: "model", message: "Disabled model." });
  });
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  delete h.snapshot(h.parent).statusUnavailableReason;
  const replay = await h.start();
  if (replay.returned !== "replayed") throw new Error("Missing replay");
  expect(replay.run.status).toBe("failed");
  expect(replay.run.problem?.reason).toBe("Disabled model.");
  expect(replay.run.deliveryProblem?.correction).toContain("odt_get_subagent");
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(replay)))).toBeLessThanOrEqual(
    4096,
  );
  expect((await h.get(first.subagentId)).deliveryProblem?.reason).toBe(reason);
});

test("a synchronous failure can omit a large prompt preview without losing the exact model or the cause", async () => {
  const h = await fixture();
  h.control.beforeStart = Effect.fail(
    new HostValidationError({ field: "model", message: "Disabled model." }),
  );
  const input = { ...request, prompt: "\u0001".repeat(240) };
  const wait = h.start({ ...input, mode: "wait" });
  await h.start(input);
  await h.flush();
  const reply = await wait;
  expect(reply).toMatchObject({
    returned: "completed",
    run: { model: input.model, problem: { reason: "Disabled model." } },
  });
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(reply)))).toBeLessThanOrEqual(
    4096,
  );
  const replay = await h.start(input);
  expect(replay).toMatchObject({
    returned: "replayed",
    run: { model: input.model, problem: { reason: "Disabled model." } },
  });
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(replay)))).toBeLessThanOrEqual(
    4096,
  );
  expect(h.host.listRuns(h.scope)[0]?.run.promptPreview).toBe(input.prompt);
});

test("a launch failure is visible without a saved session, and a retry is a read", async () => {
  const h = await fixture();
  h.control.beforeStart = Effect.fail(
    new HostValidationError({ field: "profile", message: "Profile disabled." }),
  );
  const reply = await h.start();
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const result = await h.get(reply.subagentId);
  expect(result).toMatchObject({
    status: "failed",
    problem: { reason: "Profile disabled." },
    delivery: "delivered",
  });
  expect(result.session).toBeUndefined();
  expect(await run(h.host.list(h.scope))).toEqual([]);
  expect(await h.start()).toMatchObject({ returned: "replayed", run: { status: "failed" } });
  expect(h.notices).toHaveLength(1);

  const history = h.history.get("parent")!;
  history.unshift({
    role: "assistant",
    messageId: "m",
    timestamp,
    text: "",
    parts: [
      {
        kind: "tool",
        tool: "odt_start_subagent",
        toolType: "workflow",
        partId: "p",
        messageId: "m",
        callId: "c",
        status: "completed",
        input: { ...request },
        output: JSON.stringify(reply),
      },
    ],
  });
  const restarted = createSubagentCoordinator(h.deps);
  const projected = await run(restarted.project(h.parent, history));
  expect(projected.flatMap((entry) => entry.subagentRuns ?? [])).toMatchObject([
    {
      title: request.title,
      model: request.model,
      runId: reply.runId,
      promptPreview: request.prompt,
      problem: { reason: "Profile disabled." },
      status: "failed",
      delivery: "delivered",
    },
  ]);
  history[1]!.text = history[1]!.text.replace("Profile disabled.", "Changed by another client.");
  expect(
    (await run(restarted.project(h.parent, history))).flatMap((entry) => entry.subagentRuns ?? []),
  ).toEqual([]);
  await h.flush();
  expect(restarted.listRuns(h.scope)).toEqual([]);
  expect(h.notices).toHaveLength(1);
});
