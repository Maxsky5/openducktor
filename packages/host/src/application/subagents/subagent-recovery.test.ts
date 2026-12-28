import { describe, expect, spyOn, test } from "bun:test";
import {
  type AgentSessionLiveRef,
  type AgentTurnOutcome,
  type SubagentStartInput,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Deferred, Effect } from "effect";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { runtimeQueryError } from "../../ports/runtime-query-error";
import { runOnTestRunner } from "../../test-support/test-runner";
import { sessionLiveRef } from "../agent-sessions/agent-session-continuation-errors";
import { createSessionFactConsumer } from "../agent-sessions/session-fact-consumer";
import { createOutageRecovery } from "../runners/outage-recovery";
import { request, setupSubagentTests, timestamp, transcript } from "./test-support/coordinator";

const run = runOnTestRunner;
const fixture = setupSubagentTests();
const at = Date.parse(timestamp);
const later = at + 60_000;
/** A parent on a remote runner. Its agents and its journal continue while no server runs. */
const setup = async () => {
  const h = await fixture();
  const unused = () => Effect.void;
  const consumer = createSessionFactConsumer({
    workspace: {
      recordActivity: unused,
      recordObservedMessage: unused,
      syncTitleAfterTurn: unused,
    },
    readOpenWorkspace: () => Effect.succeed({ workspaceId: h.scope.workspaceId }),
    tasks: { recordAgentSessionActivity: () => Effect.succeed(null) },
    turns: h.turns,
    publishActivityRecords: unused,
    reportPersistenceFault: unused,
    log: unused,
  });
  // The parent takes a result only between its turns, as Claude does.
  const canSteer = spyOn(h.deps.messages, "canSteerNotice").mockReturnValue(Effect.succeed(false));
  let server = h.host;
  const openRecovery = () =>
    createOutageRecovery({
      awaitedTargets: (scope) => server.awaitedTargets(scope),
      continueSessions: (scope, missed) => server.recover(scope, missed),
      readHistory: h.deps.readHistory,
    });
  let recovery = openRecovery();
  /** The live sessions of the runner. A closed session is not in its snapshot. */
  const live = new Set<AgentSessionLiveRef>([h.parent]);
  const journal: SessionFact[] = [];
  const failures: string[] = [];

  const runtime = {
    accept: (ref: AgentSessionLiveRef, id: string, text: string, startedAtMs = at) => {
      const messages = h.history.get(ref.externalSessionId) ?? [];
      h.history.set(ref.externalSessionId, [
        ...messages,
        {
          messageId: `native-${id}`,
          role: "user",
          timestamp,
          text,
          state: "read",
          displayParts: [],
          parts: [],
        },
      ]);
      h.snapshot(ref).activity = "running";
      journal.push({
        kind: "user_message_accepted",
        ref: sessionLiveRef(ref),
        userMessageId: `native-${id}`,
        userMessageHash: agentSessionMessageFingerprint(text),
        startedAtMs,
        model: null,
        titleText: "",
        submissionId: id,
      });
    },
    end: (ref: AgentSessionLiveRef, text: string, outcome: AgentTurnOutcome = "completed") => {
      const messages = h.history.get(ref.externalSessionId)!;
      const userMessageId = messages.findLast(({ role }) => role === "user")!.messageId;
      const messageId = `reply-${messages.length}`;
      messages.push({ role: "assistant", messageId, text, timestamp, parts: [] });
      h.snapshot(ref).activity = "idle";
      journal.push({
        kind: "turn_ended",
        ref: sessionLiveRef(ref),
        completedAtMs: at,
        outcome,
        turn: { userMessageId, durationMs: 1, finalMessageId: messageId, interruption: null },
      });
    },
  };
  /** The link replays the facts. The server then reads the first snapshot of the runner. */
  const connect = async (
    link: "kept" | "lost before its snapshot" | "lost in the recovery" = "kept",
  ) => {
    const connection = recovery.forLink(
      () => link === "kept",
      (failure) => Effect.sync(() => void failures.push(failure.message)),
    );
    for (const fact of journal.splice(0)) {
      await run(consumer.apply(fact));
      connection.committed(fact);
    }
    if (link === "lost before its snapshot") return;
    const sessions = [...live].map((ref) => h.snapshot(ref));
    const missed = await run(
      connection.recover({ type: "snapshot", ...h.scope, sessions, messageQueues: [] }),
    );
    if (missed) server.observe(missed.changes);
    await h.flush();
  };
  const restart = () => {
    server = h.restart();
    recovery = openRecovery();
  };
  const launch = async (input: SubagentStartInput = request, from = h.caller) => {
    const started = await h.start(input, from);
    if (started.returned !== "started") throw new Error("The launch must not wait.");
    await h.flush();
    const child = h.child(started.subagentId);
    h.snapshot(child).activity = "running";
    live.add(child);
    return { ...started, child };
  };
  const texts = () =>
    h.notices.map(({ parts: [part] }) => (part?.kind === "text" ? part.text : ""));
  /** The parent turn that launches the subagents. */
  runtime.accept(h.parent, "prompt", "Delegate the work.");
  await connect();
  return {
    ...h,
    failures,
    canSteer,
    runtime,
    connect,
    restart,
    launch,
    live,
    texts,
    server: () => server,
  };
};

describe("a server restart", () => {
  const childEnds = ["before the stop", "while no server runs", "after the reconnect"] as const;
  const parents = ["idle", "busy", "closed"] as const;
  const firstLinks = ["kept", "lost before its snapshot", "lost in the recovery"] as const;
  test.each(
    childEnds.flatMap((childEnd) =>
      parents.flatMap((parent) =>
        firstLinks.map((firstLink) => [childEnd, parent, firstLink] as const),
      ),
    ),
  )(
    "a subagent that ends %s reports once to its %s parent, with the first link %s",
    async (childEnd, parent, firstLink) => {
      const h = await setup();
      const { subagentId, child, runId } = await h.launch();
      if (childEnd === "before the stop") {
        await h.end(child, "The cache is safe.");
        h.snapshot(child).activity = "idle";
        await h.flush();
      }
      h.restart();
      if (childEnd === "while no server runs") h.runtime.end(child, "The cache is safe.");
      if (parent !== "busy") h.runtime.end(h.parent, "Waiting.");
      if (parent === "closed") {
        h.live.delete(h.parent);
        const { read } = h.deps.live;
        spyOn(h.deps.live, "read").mockImplementation((ref) =>
          h.live.has(h.parent) ? read(ref) : Effect.succeed({ type: "missing", ref }),
        );
      }
      if (firstLink !== "kept") await h.connect(firstLink);
      // Another server then finds the facts committed, and nothing in memory.
      if (firstLink === "lost before its snapshot") h.restart();
      await h.connect();
      if (childEnd === "after the reconnect") {
        expect(h.server().listRuns(h.scope)).toMatchObject([{ run: { runId, status: "active" } }]);
        await h.end(child, "The cache is safe.");
        h.snapshot(child).activity = "idle";
        await h.flush();
      }
      if (parent !== "idle") {
        expect(h.notices).toHaveLength(0);
        h.live.add(h.parent);
        h.snapshot(h.parent).activity = "idle";
        h.upsert(h.parent);
        await h.flush();
      }

      expect(h.texts()).toEqual([expect.stringContaining('"answer":"The cache is safe."')]);
      expect(await h.get(subagentId)).toMatchObject({
        runId,
        status: "succeeded",
        delivery: "delivered",
        preview: "The cache is safe.",
      });
      expect(h.server().hasWork(h.parent)).toBe(false);

      await h.connect();
      h.restart();
      await h.connect();
      expect(h.notices).toHaveLength(1);
      expect(h.failures).toEqual([]);
    },
  );

  test.each(["result", "wait result"] as const)(
    "a %s that the parent read before the stop is not sent again without its saved receipt",
    async (kind) => {
      const h = await setup();
      const { relateTurn } = h.turns;
      const lost = spyOn(h.turns, "relateTurn").mockImplementation((turn, relation) =>
        relation.resultOf ? Effect.void : relateTurn(turn, relation),
      );
      let child: AgentSessionLiveRef;
      let subagentId: string;
      if (kind === "wait result") {
        const wait = h.start({ ...request, mode: "wait" });
        await run(Deferred.await(h.firstSend));
        await h.flush();
        await h.end(h.sent[0]!, "Done.");
        const reply = await wait;
        if (reply.returned !== "completed") throw new Error("The wait must get the result.");
        ({ subagentId } = reply.run);
        child = h.child(subagentId);
        h.history.get("parent")!.push({
          role: "assistant",
          messageId: "tool-call",
          timestamp,
          text: "",
          parts: [
            {
              kind: "tool",
              tool: "odt_start_subagent",
              toolType: "workflow",
              partId: "part",
              messageId: "tool-call",
              callId: "call",
              status: "completed",
              output: JSON.stringify(reply),
            },
          ],
        });
        await h.flush();
      } else {
        ({ child, subagentId } = await h.launch());
        h.snapshot(h.parent).activity = "idle";
        await h.end(child, "Done.");
        await h.flush();
      }
      h.snapshot(child).activity = "idle";
      const sent = h.notices.length;
      lost.mockRestore();

      h.restart();
      h.runtime.end(h.parent, "Read it.");
      await h.connect();
      expect(await h.get(subagentId)).toMatchObject({ status: "succeeded", delivery: "delivered" });
      expect(h.notices).toHaveLength(sent);
      // The next server finds the receipt that this one saved.
      await h.flush();
      expect(await run(h.turns.listUnreportedSubagents(h.scope))).toEqual([]);
    },
  );

  test("a notice that the running parent reads after the restart is not sent again", async () => {
    const h = await setup();
    h.canSteer.mockReturnValue(Effect.succeed(true));
    h.control.noticeUnknown = true;
    const { child, subagentId } = await h.launch();
    await h.end(child, "Done.");
    h.snapshot(child).activity = "idle";
    await h.flush();
    expect(h.notices).toMatchObject([{ delivery: "steer" }]);

    h.control.noticeUnknown = false;
    h.restart();
    await h.connect();
    expect(h.notices).toHaveLength(1);
    const read = await run(h.accept({ ...h.notices[0]!, submissionId: "from-the-inbox" }));
    h.server().observe([
      transcript({ ...read, sessionRef: h.parent, submissionId: undefined }),
      { type: "session_upsert", session: { ...h.snapshot(h.parent), activity: "idle" } },
    ]);
    h.snapshot(h.parent).activity = "idle";
    await h.flush();
    expect(await h.get(subagentId)).toMatchObject({ delivery: "delivered" });
    expect(h.notices).toHaveLength(1);
  });

  test.each(["was archived", "was stopped", "took another message"] as const)(
    "a result that the user can still resend does not wake a parent that %s",
    async (state) => {
      const h = await setup();
      const { child, subagentId, runId } = await h.launch();
      await h.end(child, "Done.");
      h.snapshot(child).activity = "idle";
      await h.flush();
      h.restart();
      if (state === "was archived")
        await run(
          h.owners.archive({
            workspaceId: h.scope.workspaceId,
            sessionId: "parent",
            archivedAt: later,
          }),
        );
      if (state === "took another message")
        h.runtime.accept(h.parent, "more", "Go on without it.", later);
      h.runtime.end(h.parent, "Ended.", state === "was stopped" ? "interrupted" : "completed");
      await h.connect();
      expect(h.notices).toHaveLength(0);
      expect(h.failures).toEqual([]);
      if (state === "was archived") return;
      expect(await h.get(subagentId)).toMatchObject({ status: "succeeded", delivery: "unknown" });
      await run(h.server().resend({ ...h.scope, subagentId, runId }));
      await h.flush();
      expect(h.notices).toHaveLength(1);
    },
  );

  test("a question that a subagent asks while no server runs reaches its parent once", async () => {
    const h = await setup();
    const { child, subagentId, runId } = await h.launch();
    h.restart();
    h.runtime.end(h.parent, "Waiting.");
    const asking = h.snapshot(child);
    asking.activity = "waiting_for_question";
    asking.pendingQuestions = [
      { requestId: "q", questions: [{ header: "Scope", question: "Which files?", options: [] }] },
    ];
    await h.connect();
    const { status, questions } = await h.get(subagentId);
    expect(status).toBe("waiting");
    const { requestId } = questions[0]!;
    expect(h.texts()).toEqual([expect.stringContaining(requestId)]);

    // The parent keeps the question of the earlier server, and can still answer it.
    h.restart();
    await h.connect();
    expect(h.notices).toHaveLength(1);
    await run(
      h.server().tools.odt_answer_subagent_question(h.caller, {
        subagentId,
        runId,
        requestId,
        answers: [["src"]],
      }),
    );
    expect(h.replies).toMatchObject([{ requestId: "q", answers: [["src"]] }]);
  });

  test("a subagent waits for its own subagent across a restart", async () => {
    const h = await setup();
    const outer = await h.launch();
    const inner = await h.launch(request, h.childCaller(outer.subagentId));
    h.restart();
    h.runtime.end(h.parent, "Waiting.");
    h.runtime.end(outer.child, "I wait for the inner review.");
    h.runtime.end(inner.child, "Inner answer.");
    await h.connect();
    expect(h.notices).toMatchObject([{ externalSessionId: outer.child.externalSessionId }]);
    expect(h.texts()).toEqual([expect.stringContaining("Inner answer.")]);
    expect(await h.get(outer.subagentId)).toMatchObject({ status: "active" });

    await h.end(outer.child, "Combined answer.");
    await h.flush();
    expect(h.notices).toHaveLength(2);
    expect(h.texts()[1]).toContain("Combined answer.");
    expect(await h.get(outer.subagentId)).toMatchObject({
      status: "succeeded",
      delivery: "delivered",
    });
  });

  test("a prompt that the runtime accepted as the server stopped still reports", async () => {
    const h = await setup();
    h.control.unknown = true;
    const { child, subagentId, runId } = await h.launch();
    h.restart();
    h.runtime.end(h.parent, "Waiting.");
    h.runtime.accept(child, runId, request.prompt);
    h.runtime.end(child, "First answer.");
    await h.connect();
    expect(h.texts()).toEqual([expect.stringContaining("First answer.")]);
    expect(await h.get(subagentId)).toMatchObject({ runId, status: "succeeded" });

    // A follow-up that no server saw starts another run.
    h.restart();
    h.runtime.accept(child, "follow-up", "Check again.", later);
    h.runtime.end(child, "Second answer.");
    await h.connect();
    expect(h.texts()).toEqual([
      expect.stringContaining("First answer."),
      expect.stringContaining("Second answer."),
    ]);
  });

  test("a subagent that stopped with its runner fails once", async () => {
    const h = await setup();
    const { child, subagentId } = await h.launch();
    h.restart();
    h.runtime.end(h.parent, "Waiting.");
    h.live.delete(child);
    await h.connect();
    expect(await h.get(subagentId)).toMatchObject({
      status: "failed",
      problem: { reason: expect.stringContaining("closed") },
      delivery: "delivered",
    });
    h.restart();
    await h.connect();
    expect(h.notices).toHaveLength(1);
  });

  test("an unreadable parent gets no unchecked result, and the server reports it", async () => {
    const h = await setup();
    const { child, subagentId } = await h.launch();
    const { readHistory } = h.deps;
    spyOn(h.deps, "readHistory").mockImplementation((ref) =>
      ref.externalSessionId === "parent"
        ? Effect.fail(
            runtimeQueryError("loadSessionHistory", ref, "runtime_unavailable", "Unreadable."),
          )
        : readHistory(ref),
    );
    h.restart();
    h.runtime.end(h.parent, "Waiting.");
    h.runtime.end(child, "Done.");
    await h.connect();
    expect(h.notices).toHaveLength(0);
    expect(h.failures).toEqual([expect.stringMatching(/'Review'.*Unreadable\./)]);
    expect((await h.get(subagentId)).status).toBe("unconfirmed");
  });
});
