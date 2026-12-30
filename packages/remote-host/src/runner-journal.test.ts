import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { Effect } from "effect";
import { createSqliteRunnerStoreManager } from "../../host/src/adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteJournalStore } from "../../host/src/adapters/sqlite/runner-store/sqlite-journal-store";
import { createCheckout, createRunnerFixture, register } from "./runner-network.test-support";

const run = Effect.runPromise;

// The test restarts a real server three times, and each start migrates or opens its stores.
test("a failed cursor write rolls back acceptance and queue removal until the same runner reconnects", async () => {
  const { root, server, controller, wait, restartServer, connect, takeFailure } =
    await createRunnerFixture();
  const local = createSqliteRunnerStoreManager({ configRoot: join(root, "alpha") });
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    const { runnerId } = await connect("alpha");
    const workingDirectory = await createCheckout(join(root, "work"));
    const workspaceId = await register(server, runnerId, workingDirectory);
    await run(controller.disable());
    await wait(runnerId, "offline");
    const ref = {
      workspaceId,
      runnerId,
      workingDirectory,
      runtimeKind: "codex" as const,
      externalSessionId: "native",
    };
    db.query(`INSERT INTO workspace_sessions(workspace_id,id,runtime_kind,runtime_profile_id,runner_id,external_session_id,execution_kind,working_directory,created_at_ms,updated_at_ms)
      VALUES(?,'chat','codex','codex',?,'native','local_repo_root',?,1000,1000)`).run(
      workspaceId,
      runnerId,
      workingDirectory,
    );
    db.query(`INSERT INTO session_message_queues(workspace_id,runner_id,runtime_kind,working_directory,external_session_id,owner_kind,workspace_session_id,updated_at_ms,pause_cause)
      VALUES(?,?,'codex',?,'native','repository','chat',1000,'acceptance_unknown')`).run(
      workspaceId,
      runnerId,
      workingDirectory,
    );
    db.query(`INSERT INTO session_message_queue_entries(submission_id, workspace_id,runner_id,runtime_kind, working_directory, external_session_id,position,queued_at,state,parts_json)
      VALUES('question',?,?,'codex',?,'native',0,'2026-12-01T10:00:00.000Z','acceptance_unknown','[{"kind":"text","text":"Review"}]')`).run(
      workspaceId,
      runnerId,
      workingDirectory,
    );
    db.run(`CREATE TRIGGER stop_cursor BEFORE INSERT ON runner_journal_cursors
      BEGIN SELECT RAISE(ABORT,'cursor write interrupted'); END;`);
    const facts = createSqliteJournalStore(local);
    await run(
      facts.append({
        kind: "user_message_accepted",
        ref,
        userMessageId: "input",
        userMessageHash: "hash",
        titleText: "Review",
        startedAtMs: 2000,
        model: null,
        submissionId: "question",
      }),
    );
    // Each fact costs several disk flushes, so a long replay belongs in the journal unit test.
    for (let i = 1; i <= 3; i++)
      await run(facts.append({ kind: "session_activity", rootRef: ref, atMs: 2000 + i }));
    const firstRestart = await restartServer();
    const stalled = await wait(runnerId, "stalled");
    expect(stalled.reason).toContain("session fact 1");
    // The journal reports the fact that it cannot apply. The recovery that waits for it reports too.
    for (let i = 0; i < 2; i++)
      expect(String((await takeFailure()).cause)).toContain("Cannot apply session fact 1");
    expect(db.query("SELECT user_message_id FROM agent_session_turns").values()).toEqual([]);
    expect(db.query("SELECT submission_id FROM session_message_queue_entries").values()).toEqual([
      ["question"],
    ]);
    expect(db.query("SELECT applied_cursor FROM runner_journal_cursors").values()).toEqual([]);
    expect((await run(facts.readAfter(0, 40))).rows).toHaveLength(4);
    expect(
      (await run(Effect.flip(firstRestart.server.dispatch("system_get_platform", { runnerId }))))
        .message,
    ).toContain("recovering");
    db.run("DROP TRIGGER stop_cursor");
    const secondRestart = await restartServer();
    // The runner reconnects after backoff, then replays the journal before it goes online.
    const reconnected = await wait(runnerId, "recovering");
    expect((await wait(runnerId, "online")).instanceId).toBe(reconnected.instanceId);
    expect(db.query("SELECT user_message_id FROM agent_session_turns").values()).toEqual([
      ["input"],
    ]);
    expect(db.query("SELECT submission_id FROM session_message_queue_entries").values()).toEqual(
      [],
    );
    expect(db.query("SELECT applied_cursor FROM runner_journal_cursors").values()).toEqual([[4]]);
    expect(
      await run(
        secondRestart.server.dispatch("workspace_session_get", { workspaceId, sessionId: "chat" }),
      ),
    ).toMatchObject({ lastActivityAt: 2003 });
    await restartServer();
    await wait(runnerId, "online");
    expect(await run(facts.readAfter(0, 40))).toEqual({ lastCursor: 4, rows: [] });
    expect(db.query("SELECT user_message_id FROM agent_session_turns").values()).toEqual([
      ["input"],
    ]);
  } finally {
    db.close();
    await run(local.dispose());
  }
}, 15000);

// The runner reconnects over a real socket after its backoff interval.
test("clients see why a replay stopped, also while the runner is offline, until a repair", async () => {
  const { root, server, controller, configuration, enable, wait, connect, takeFailure } =
    await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const workingDirectory = await createCheckout(join(root, "work"));
  const workspaceId = await register(server, runnerId, workingDirectory);
  const local = createSqliteRunnerStoreManager({ configRoot: join(root, "alpha") });
  const store = new Database(join(root, "alpha", "runner.sqlite"), { readwrite: true });
  try {
    const facts = createSqliteJournalStore(local);
    const rootRef = {
      workspaceId,
      runnerId,
      workingDirectory,
      runtimeKind: "codex" as const,
      externalSessionId: "native",
    };
    const lost = await run(facts.append({ kind: "session_activity", rootRef, atMs: 1 }));
    await run(facts.append({ kind: "session_activity", rootRef, atMs: 2 }));
    const saved = store
      .query<{ json: string }, [number]>(
        "SELECT fact_json AS json FROM runner_session_facts WHERE cursor=?",
      )
      .get(lost);
    store.query("DELETE FROM runner_session_facts WHERE cursor=?").run(lost);
    await run(controller.disable());
    await wait(runnerId, "offline");
    await enable(configuration.listenPort);

    const cause = `Cannot replay missing session fact ${lost}. Restore the runner journal.`;
    expect((await wait(runnerId, "stalled")).reason).toBe(cause);
    const offline = await wait(runnerId, "offline");
    store
      .query("INSERT INTO runner_session_facts(cursor, fact_json) VALUES(?,?)")
      .run(lost, saved!.json);
    expect(offline.reason).toBe(cause);
    // The runner reports the fault that it found, and the server the fault that it shows.
    for (let i = 0; i < 2; i++) expect(String((await takeFailure()).cause)).toContain(cause);
    expect((await wait(runnerId, "online")).reason).toBeUndefined();
  } finally {
    store.close();
    await run(local.dispose());
  }
}, 5000);
