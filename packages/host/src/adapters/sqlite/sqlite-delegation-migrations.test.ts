import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { hostMigrationsFolder, runnerMigrationsFolder } from "./sqlite-migration-assets";

test("upgrading populated server and runner stores keeps side chats, snoozes, turns and profile choices", async () => {
  const folder = await mkdtemp(join(tmpdir(), "odt-upgrade-"));
  const runnerPath = join(folder, "runner.sqlite");
  const runner = new Database(runnerPath);
  const host = new Database(":memory:");
  try {
    const steps = readMigrationFiles({ migrationsFolder: runnerMigrationsFolder });
    const migrations = readMigrationFiles({ migrationsFolder: hostMigrationsFolder });
    for (const sql of steps[0]!.sql) runner.run(sql);
    runner.run("INSERT INTO runner_identity VALUES (1,?)", [TEST_RUNNER_ID]);
    host.run("ATTACH DATABASE ? AS runner", [runnerPath]);
    host.run("CREATE TEMP TABLE runner_split_task_worktrees(workspace_id TEXT,task_id TEXT)");
    host.run("PRAGMA foreign_keys=OFF");
    const subagentMigrationIndex = 18;
    for (const migration of migrations.slice(0, subagentMigrationIndex)) {
      for (const sql of migration.sql) host.run(sql);
    }
    host.run("PRAGMA foreign_keys=ON");
    host.run(
      "INSERT INTO workspaces (workspace_id, workspace_name, branch_prefix, default_target_branch, closed) VALUES ('ws','Workspace','odt','main',0)",
    );
    host.run(
      "INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms) VALUES ('ws','task','Build','open','task',2,1,1)",
    );
    host.run(
      "INSERT INTO session_snoozes (workspace_id,chat_key,task_id,snoozed_at_ms,wake_at_ms) VALUES ('ws','parent','task',1,10)",
    );
    host.run(
      "INSERT INTO side_chats (workspace_id,id,parent_key,child_key,task_id,task_role,task_title,first_message_id,copy) VALUES ('ws','chat','parent','child','task','build','Title','first','{}')",
    );
    host.run(
      "INSERT INTO agent_session_turns (workspace_id,runtime_kind,external_session_id,user_message_id,user_message_hash,started_at_ms,completed_at_ms,outcome) VALUES ('ws','codex','a','first','hash',1,5,'completed')",
    );
    runner.run(
      "INSERT INTO runtime_profiles (id,runtime_kind,name,enabled,executable_path,created_at_ms) VALUES ('work','claude','Work',1,'/bin/claude',1)",
    );
    host.run("DETACH DATABASE runner");
    for (const sql of steps[1]!.sql) runner.run(sql);
    for (const sql of migrations[subagentMigrationIndex]!.sql) host.run(sql);
    expect(host.query("SELECT chat_key,wake_at_ms FROM session_snoozes").values()).toEqual([
      ["parent", 10],
    ]);
    expect(host.query("SELECT first_message_id,copy,delegation FROM side_chats").values()).toEqual([
      ["first", "{}", null],
    ]);
    expect(
      host.query("SELECT user_message_hash,outcome,delegation FROM agent_session_turns").values(),
    ).toEqual([["hash", "completed", null]]);
    expect(
      runner
        .query(
          "SELECT enabled,executable_path,disabled_models_json FROM runtime_profiles WHERE id='work'",
        )
        .values(),
    ).toEqual([[1, "/bin/claude", "[]"]]);
    expect(() => runner.run("UPDATE runtime_profiles SET disabled_models_json='{}'")).toThrow();
    expect(() =>
      host.run(`UPDATE side_chats SET delegation='{"clientRequestId":"one"}'`),
    ).toThrow();
    expect(host.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(runner.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
  } finally {
    host.close();
    runner.close();
    await removeTestDirectory(folder);
  }
});
