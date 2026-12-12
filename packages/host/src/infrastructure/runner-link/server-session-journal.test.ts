import { describe, expect, test } from "bun:test";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Deferred, Effect } from "effect";
import { openTestLinkEnds } from "../../test-support/test-runner-link";
import { createRunnerSessionJournal } from "./runner-session-journal";
import { createServerSessionJournal, type ServerSessionJournal } from "./server-session-journal";

const RUNNER_ID = "0b6f7f0e-9d38-4c39-9b46-6f1e8f6b3a51";

const activity = (externalSessionId: string, atMs: number): SessionFact => ({
  kind: "session_activity",
  rootRef: {
    runnerId: RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "codex",
    workingDirectory: "/repo",
    externalSessionId,
  },
  atMs,
});

/** A journal frame body: a fact, or a body of another kind that the server cannot read. */
const body = (value: SessionFact | { kind: string }) =>
  new TextEncoder().encode(JSON.stringify(value));

const createJournal = (apply: (fact: SessionFact) => Effect.Effect<void>) => {
  const failures: unknown[] = [];
  const closes: Error[] = [];
  const journal = createServerSessionJournal({
    apply,
    reportFailure: (cause) => failures.push(cause),
    closeLink: (cause) => closes.push(cause),
  });
  return { journal, failures, closes };
};

const settle = (journal: ServerSessionJournal, cursor: number) =>
  Effect.runPromise(journal.awaitApplied(cursor));

describe("server session journal", () => {
  test("applies facts one at a time in cursor order: a slow first apply blocks the second", async () => {
    const order: string[] = [];
    const first = Deferred.makeUnsafe<void>();
    const { journal } = createJournal((fact) =>
      fact.kind === "session_activity" && fact.rootRef.externalSessionId === "a"
        ? Deferred.await(first).pipe(Effect.andThen(Effect.sync(() => order.push("a"))))
        : Effect.sync(() =>
            order.push(fact.kind === "session_activity" ? fact.rootRef.externalSessionId : ""),
          ),
    );
    journal.receive({ cursor: 1, body: body(activity("a", 1)) });
    journal.receive({ cursor: 2, body: body(activity("b", 2)) });
    await Bun.sleep(5);
    expect(order).toEqual([]);
    Deferred.doneUnsafe(first, Effect.void);
    await settle(journal, 2);
    expect(order).toEqual(["a", "b"]);
    journal.close();
  });

  test("counts every fact as applied, also a skipped or failed one", async () => {
    const { journal, failures } = createJournal(() => Effect.die(new Error("apply bug")));
    journal.receive({ cursor: 1, body: body(activity("a", 1)) });
    // A fact of a newer runner is skipped without a failure.
    journal.receive({ cursor: 2, body: body({ kind: "session_archived" }) });
    // An invalid fact is reported and skipped.
    journal.receive({ cursor: 3, body: body({ kind: "session_activity" }) });
    await settle(journal, 3);
    expect(failures).toHaveLength(2);
    journal.close();
  });

  test("closes the link when a cursor does not increase", () => {
    const { journal, closes } = createJournal(() => Effect.void);
    journal.receive({ cursor: 2, body: body(activity("a", 1)) });
    journal.receive({ cursor: 2, body: body(activity("a", 1)) });
    expect(closes).toHaveLength(1);
    journal.close();
  });

  test("awaitApplied fails when the journal closes first", async () => {
    const blocked = Deferred.makeUnsafe<void>();
    const { journal } = createJournal(() => Deferred.await(blocked));
    journal.receive({ cursor: 1, body: body(activity("a", 1)) });
    const waiting = Effect.runPromise(Effect.result(journal.awaitApplied(1)));
    journal.close();
    const result = await waiting;
    expect(result._tag).toBe("Failure");
  });

  test("delivers runner facts over a real link", async () => {
    const applied: SessionFact[] = [];
    const serverJournal = createServerSessionJournal({
      apply: (fact) => Effect.sync(() => applied.push(fact)),
      reportFailure: () => {},
      closeLink: () => {},
    });
    const responder = { invoke: async () => ({ result: null }), isCancellable: () => false };
    const { server, runner } = await openTestLinkEnds({
      serverResponder: responder,
      runnerResponder: responder,
      onJournalFrame: (frame) => serverJournal.receive(frame),
    });
    const runnerJournal = createRunnerSessionJournal({
      sendFrame: runner.sendFrame,
      log: () => {},
    });
    const facts = ["a", "b", "c"].map((id, index) => activity(id, index));
    for (const fact of facts) runnerJournal.append(fact);
    await settle(serverJournal, 3);
    expect(applied).toEqual(facts);
    serverJournal.close();
    runner.close(new Error("done"));
    server.close(new Error("done"));
  });
});
