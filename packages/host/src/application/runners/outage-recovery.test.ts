import { expect, test } from "bun:test";
import type { AgentSessionLiveRef, AgentSessionLiveSnapshot } from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { setupSubagentTests, timestamp } from "../subagents/test-support/coordinator";
import { createOutageRecovery } from "./outage-recovery";
import { runOnTestRunner } from "../../test-support/test-runner";

const run = runOnTestRunner;
const fixture = setupSubagentTests();
const at = Date.parse(timestamp);

/** A subagent whose runner loses its link while the child works. */
const outage = async () => {
  const h = await fixture();
  const started = await h.start();
  if (started.returned !== "started") throw new Error("The launch must not wait.");
  const { subagentId } = started;
  await h.flush();
  h.snapshot(h.parent).activity = "idle";
  const child = h.child(subagentId);
  h.snapshot(child).activity = "running";
  const recovery = createOutageRecovery({
    awaitedTargets: h.host.awaitedTargets,
    continueSessions: h.host.recover,
    readHistory: h.deps.readHistory,
  });
  const reconnect = (current = true) => {
    const link = recovery.forLink(
      () => current,
      () => Effect.void,
    );
    return {
      committed: link.committed,
      recover: async (...sessions: AgentSessionLiveSnapshot[]) => {
        const missed = await run(
          link.recover({ type: "snapshot", ...h.scope, sessions, messageQueues: [] }),
        );
        if (missed) h.host.observe(missed.changes);
        await h.flush();
        return missed;
      },
    };
  };
  /** The runtime ends the turn. Only the journal and the native history keep it. */
  const endUnseen = (ref: AgentSessionLiveRef, text: string, reported = "reply"): SessionFact => {
    const history = h.history.get(ref.externalSessionId)!;
    const userMessageId = history.at(-1)!.messageId;
    history.push({ role: "assistant", messageId: "reply", text, timestamp, parts: [] });
    h.snapshot(ref).activity = "idle";
    return {
      kind: "turn_ended",
      ref: {
        ...h.scope,
        runtimeKind: ref.runtimeKind,
        workingDirectory: ref.workingDirectory,
        externalSessionId: ref.externalSessionId,
      },
      completedAtMs: at,
      outcome: "completed",
      turn: { userMessageId, durationMs: 1, finalMessageId: reported, interruption: null },
    };
  };
  const sessions = () => [h.snapshot(h.parent), h.snapshot(child)];
  const noticeTexts = () =>
    h.notices.map(({ parts }) => (parts[0]?.kind === "text" ? parts[0].text : ""));
  return { ...h, subagentId, child, reconnect, endUnseen, sessions, noticeTexts };
};

test("a subagent that ended in an outage gives its result to the parent once", async () => {
  const h = await outage();
  const link = h.reconnect();
  link.committed(h.endUnseen(h.child, "The cache is safe."));
  const missed = await link.recover(...h.sessions());

  expect([...missed!.replyIds]).toEqual([[agentSessionRefKey(h.child), "reply"]]);
  expect(await h.get(h.subagentId)).toMatchObject({ status: "succeeded", delivery: "delivered" });
  expect(h.noticeTexts()).toEqual([expect.stringContaining("The cache is safe.")]);
  expect(h.host.hasWork(h.parent)).toBe(false);

  await h.reconnect().recover(...h.sessions());
  expect(h.notices).toHaveLength(1);
});

test("a link that fails before its snapshot leaves the saved turn end to the next link", async () => {
  const h = await outage();
  const lost = h.reconnect(false);
  lost.committed(h.endUnseen(h.child, "Done."));
  expect(await lost.recover(...h.sessions())).toBeNull();
  expect(await h.get(h.subagentId)).toMatchObject({ status: "active" });

  await h.reconnect().recover(...h.sessions());
  expect(await h.get(h.subagentId)).toMatchObject({ status: "succeeded", preview: "Done." });
});

test("a question of an outage reaches the parent once", async () => {
  const h = await outage();
  const child = h.snapshot(h.child);
  child.activity = "waiting_for_question";
  child.pendingQuestions = [
    { requestId: "q", questions: [{ header: "Scope", question: "Which files?", options: [] }] },
  ];
  await h.reconnect().recover(...h.sessions());
  const { status, questions } = await h.get(h.subagentId);
  expect(status).toBe("waiting");
  expect(questions).toHaveLength(1);
  expect(h.noticeTexts()).toEqual([expect.stringContaining(questions[0]!.requestId)]);

  await h.reconnect().recover(...h.sessions());
  expect(h.notices).toHaveLength(1);
});

test("a turn that still runs after an outage keeps its subagent active", async () => {
  const h = await outage();
  await h.reconnect().recover(...h.sessions());
  expect(await h.get(h.subagentId)).toMatchObject({ status: "active" });
  await h.end(h.child, "Later.");
  expect(await h.get(h.subagentId)).toMatchObject({ status: "succeeded", preview: "Later." });
});

test.each([
  ["idle", "no saved turn confirms its result"],
  ["missing", "The session closed before its turn ended"],
])("a runner restart that leaves the child %s reports the lost turn", async (state, reason) => {
  const h = await outage();
  h.snapshot(h.child).activity = "idle";
  await h.reconnect().recover(...(state === "idle" ? h.sessions() : [h.snapshot(h.parent)]));
  expect(await h.get(h.subagentId)).toMatchObject({
    status: "failed",
    problem: { reason: expect.stringContaining(reason) },
  });
  expect(h.notices).toHaveLength(1);
});

test("a reply that the history does not have is a reported problem, not an empty answer", async () => {
  const h = await outage();
  const link = h.reconnect();
  link.committed(h.endUnseen(h.child, "Done.", "other"));
  await link.recover(...h.sessions());
  expect(await h.get(h.subagentId)).toMatchObject({
    status: "failed",
    problem: { reason: expect.stringContaining("its reply is not readable") },
  });
});

test("a result that the parent read in an outage is not uncertain after it", async () => {
  const h = await outage();
  h.control.noticeUnknown = true;
  const link = h.reconnect();
  link.committed(h.endUnseen(h.child, "Done."));
  await link.recover(...h.sessions());
  expect(await h.get(h.subagentId)).toMatchObject({ delivery: "unknown" });

  const [notice] = h.notices;
  const { messageId, message } = await run(h.accept(notice!));
  h.snapshot(h.parent).activity = "running";
  const next = h.reconnect();
  next.committed({
    kind: "user_message_accepted",
    ref: {
      ...h.scope,
      runtimeKind: "codex",
      workingDirectory: h.parent.workingDirectory,
      externalSessionId: "parent",
    },
    userMessageId: messageId,
    userMessageHash: message,
    startedAtMs: at,
    model: null,
    titleText: "",
    submissionId: notice!.submissionId!,
  });
  await next.recover(...h.sessions());
  expect(await h.get(h.subagentId)).toMatchObject({ delivery: "delivered" });
  expect(h.notices).toHaveLength(1);
});

test("an outage reads the history of the awaited sessions only", async () => {
  const h = await fixture();
  const recovery = createOutageRecovery({
    awaitedTargets: () => [],
    continueSessions: () => Effect.succeed({ sessions: [], failures: [] }),
    readHistory: () =>
      Effect.fail(
        new HostOperationError({ operation: "test.history", message: "Unexpected read." }),
      ),
  });
  const link = recovery.forLink(
    () => true,
    () => Effect.void,
  );
  link.committed({
    kind: "turn_ended",
    ref: {
      ...h.scope,
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "parent",
    },
    completedAtMs: at,
    outcome: "failed",
    turn: null,
  });
  const missed = await run(
    link.recover({
      type: "snapshot",
      ...h.scope,
      sessions: [h.snapshot(h.parent)],
      messageQueues: [],
    }),
  );
  expect([...missed!.turnEnds.values()]).toEqual(["failed"]);
  expect(missed!.changes.map(({ type }) => type)).toEqual(["session_upsert"]);
});
