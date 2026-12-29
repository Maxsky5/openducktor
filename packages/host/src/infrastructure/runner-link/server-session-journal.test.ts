import { describe, expect, test } from "bun:test";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Deferred, Effect } from "effect";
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

const createJournal = (
  options: Pick<Parameters<typeof createServerSessionJournal>[0], "apply" | "initialCursor">,
) => {
  const failures: unknown[] = [];
  const ack: number[] = [];
  const journal = createServerSessionJournal({
    ...options,
    acknowledge: (cursor) => ack.push(cursor),
    reportFailure: (cause) => failures.push(cause),
    closeLink: () => {},
  });
  return { journal, failures, ack };
};

const settle = (journal: ServerSessionJournal, cursor: number) =>
  Effect.runPromise(journal.awaitApplied(cursor));

describe("server session journal", () => {
  test("applies facts one at a time in cursor order: a slow first apply blocks the second", async () => {
    const order: string[] = [];
    const first = Deferred.makeUnsafe<void>();
    const { journal } = createJournal({
      apply: (fact) =>
        fact.kind === "session_activity" && fact.rootRef.externalSessionId === "a"
          ? Deferred.await(first).pipe(Effect.andThen(Effect.sync(() => order.push("a"))))
          : Effect.sync(() =>
              order.push(fact.kind === "session_activity" ? fact.rootRef.externalSessionId : ""),
            ),
    });
    journal.receive({ cursor: 1, body: body(activity("a", 1)) });
    journal.receive({ cursor: 2, body: body(activity("b", 2)) });
    await Bun.sleep(5);
    expect(order).toEqual([]);
    Deferred.doneUnsafe(first, Effect.void);
    await settle(journal, 2);
    expect(order).toEqual(["a", "b"]);
    journal.close();
  });

  test.each(["failed", "unsupported", "invalid"])(
    "holds the cursor on a %s fact",
    async (problem) => {
      const { journal, failures, ack } = createJournal({
        apply: () => (problem === "failed" ? Effect.die(new Error("apply bug")) : Effect.void),
      });
      journal.receive({
        cursor: 1,
        body: body(
          problem === "unsupported"
            ? { kind: "session_archived" }
            : problem === "invalid"
              ? { kind: "session_activity" }
              : activity("a", 1),
        ),
      });
      await expect(settle(journal, 1)).rejects.toThrow("session fact 1");
      await expect(settle(journal, 2)).rejects.toThrow("session fact 1");
      expect(failures).toHaveLength(1);
      expect(ack).toEqual([]);
    },
  );

  test("acknowledges a committed duplicate without applying its effects again", async () => {
    const applied: number[] = [];
    const { journal, ack } = createJournal({
      initialCursor: 2,
      apply: (_, cursor) => Effect.sync(() => applied.push(cursor)),
    });
    for (const cursor of [2, 3, 3, 4])
      journal.receive({ cursor, body: body(activity("a", cursor)) });
    await settle(journal, 4);
    expect(applied).toEqual([3, 4]);
    expect(ack).toEqual([2, 3, 3, 4]);
    journal.close();
  });

  test("awaitApplied fails when the journal closes first", async () => {
    const blocked = Deferred.makeUnsafe<void>();
    const { journal } = createJournal({ apply: () => Deferred.await(blocked) });
    journal.receive({ cursor: 1, body: body(activity("a", 1)) });
    const waiting = Effect.runPromise(Effect.result(journal.awaitApplied(1)));
    journal.close();
    const result = await waiting;
    expect(result._tag).toBe("Failure");
  });
});
