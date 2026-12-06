import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { openSqliteDrizzleConnection } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import { ensureSchema } from "./sqlite-host-database-migrations";
import { hostDatabaseSchema } from "./sqlite-host-database-schema";
import { applyMigrations } from "./sqlite-migrations";

const cleanups = new Set<() => Promise<void>>();
afterEach(async () => {
  await Promise.all(Array.from(cleanups, (cleanup) => cleanup()));
  cleanups.clear();
});

const migrationsFolder = fileURLToPath(new URL("./drizzle-host", import.meta.url));

/** Copies the host migrations and adds one migration with these statements. */
const addMigration = async (directory: string, statements: readonly string[]) => {
  const folder = path.join(directory, "migrations");
  await cp(migrationsFolder, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  journal.entries.push({
    idx: journal.entries.length,
    version: "6",
    when: Number.MAX_SAFE_INTEGER,
    tag: "9999_test",
    breakpoints: true,
  });
  await writeFile(journalPath, JSON.stringify(journal));
  await writeFile(
    path.join(folder, "9999_test.sql"),
    statements.join("\n--> statement-breakpoint\n"),
  );
  return folder;
};

test("a migration that rebuilds a parent table keeps the child rows", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const { session } = connection;
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        yield* ensureSchema(session, databasePath);
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0)`,
        );
        yield* run(
          `INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms)
           VALUES ('ws', 'ws-1', 'Task', 'open', 'task', 2, 1, 1)`,
        );
        yield* run(
          "INSERT INTO task_labels (workspace_id, task_id, position, label) VALUES ('ws', 'ws-1', 0, 'kept')",
        );
        const [row] = yield* session.execute(
          (db) =>
            db.values<[string]>(
              sql`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'tasks'`,
            ),
          "test.readTasksSql",
        );
        const tasksSql = row?.[0] ?? "";
        const rebuildFolder = yield* Effect.promise(() =>
          addMigration(directory, [
            tasksSql
              .replace(/^CREATE TABLE [`"]?tasks[`"]?/, "CREATE TABLE `__new_tasks`")
              .replaceAll('"tasks".', ""),
            "INSERT INTO `__new_tasks` SELECT * FROM `tasks`",
            "DROP TABLE `tasks`",
            "ALTER TABLE `__new_tasks` RENAME TO `tasks`",
          ]),
        );
        yield* applyMigrations(session, rebuildFolder, databasePath, "exact");
        const labels = yield* session.execute(
          (db) => db.values(sql`SELECT label FROM task_labels`),
          "test.readLabels",
        );
        const foreignKeys = yield* session.execute(
          (db) => db.values(sql`PRAGMA foreign_keys`),
          "test.readForeignKeys",
        );
        return { labels, foreignKeys };
      }),
    ),
  );

  expect(result.labels).toEqual([["kept"]]);
  expect(result.foreignKeys).toEqual([[1]]);
});

/** Copies the host migrations up to and including the migration at this index. */
const copyMigrationsUpTo = async (directory: string, lastIndex: number) => {
  const folder = path.join(directory, `migrations-${lastIndex}`);
  await cp(migrationsFolder, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, lastIndex + 1);
  await writeFile(journalPath, JSON.stringify(journal));
  return folder;
};

test.each(["main", "handoff preview"])(
  "upgrades a %s database to migration 0008",
  async (source) => {
    const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
    cleanups.add(() => rm(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, "database.sqlite");
    const preview = source === "handoff preview";
    const initialFolder = await copyMigrationsUpTo(directory, preview ? 4 : 7);
    if (preview) {
      const journalPath = path.join(initialFolder, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      journal.entries.push({
        idx: 5,
        version: "6",
        when: 1795306864035,
        tag: "0005_runtime_handoffs",
        breakpoints: true,
      });
      await writeFile(journalPath, JSON.stringify(journal));
      await cp(
        path.join(migrationsFolder, "0008_runtime_handoffs.sql"),
        path.join(initialFolder, "0005_runtime_handoffs.sql"),
      );
    }
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { session } = yield* openSqliteDrizzleConnection({
            databasePath,
            configureWal: false,
            configureHostDatabase: true,
            config: { schema: hostDatabaseSchema },
          });
          const run = (query: string) =>
            session.execute((db) => db.run(sql.raw(query)), "test.run");
          const read = (query: string) =>
            session.execute((db) => db.values(sql.raw(query)), "test.read");
          yield* applyMigrations(session, initialFolder, databasePath, "exact");
          yield* run(
            `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0)`,
          );
          yield* run(
            `INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms)
           VALUES ('ws', 'ws-1', 'Task to keep', 'open', 'task', 2, 1, 1)`,
          );
          if (preview) {
            yield* run(
              `INSERT INTO runtime_handoffs
             (workspace_id, task_id, task_role, first_runtime, first_session_id, working_directory,
              ordinal, source_runtime, source_session_id, target_runtime, target_session_id, first_message_id, partial_history)
             VALUES ('ws', 'ws-1', 'build', 'codex', 'first', '/repo', 0, 'codex', 'first',
                     'claude', 'second', 'first-message', 0)`,
            );
          }
          yield* ensureSchema(session, databasePath);
          yield* ensureSchema(session, databasePath);
          return {
            handoffs: yield* read("SELECT target_session_id FROM runtime_handoffs"),
            tasks: yield* read("SELECT title, workflow_id FROM tasks"),
            foreignKeys: yield* read("PRAGMA foreign_key_check"),
          };
        }),
      ),
    );
    expect(result).toEqual({
      handoffs: preview ? [["second"]] : [],
      tasks: [["Task to keep", "openducktor-spec-plan-build"]],
      foreignKeys: [],
    });
  },
);

test("0002 moves prompt overrides to their owners, Autopilot rules to the built-in workflow, and renames the cleanup commands", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 1);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0)`,
        );
        yield* run(
          `INSERT INTO workspace_build_completion_commands (workspace_id, position, command) VALUES
           ('ws', 0, 'docker compose down'),
           ('ws', 1, 'rm -rf .cache')`,
        );
        yield* run(
          `INSERT INTO global_prompt_overrides (template_id, template, base_version, enabled) VALUES
           ('system.role.build.base', 'global build', 1, 1),
           ('system.shared.workflow_guards', 'global guards', 2, 0),
           ('kickoff.qa_review', 'global kickoff', 3, NULL),
           ('kickoff.build_pull_request_generation', 'global pull request', 5, 1)`,
        );
        yield* run(
          `INSERT INTO workspace_prompt_overrides (workspace_id, template_id, template, base_version, enabled) VALUES
           ('ws', 'system.role.qa.base', 'workspace qa', 1, 1),
           ('ws', 'message.build_rebase_conflict_resolution', 'workspace message', 4, 0),
           ('ws', 'kickoff.build_pull_request_generation', 'workspace pull request', 6, 1)`,
        );
        yield* run(
          `INSERT INTO autopilot_rules (workflow_id, event_id) VALUES
           ('openducktor', 'taskProgressedToSpecReady'),
           ('custom', 'taskProgressedToSpecReady')`,
        );
        yield* run(
          `INSERT INTO autopilot_rule_actions (workflow_id, event_id, position, action_id) VALUES
           ('openducktor', 'taskProgressedToSpecReady', 0, 'startPlanner'),
           ('openducktor', 'taskProgressedToSpecReady', 1, 'startBuilder'),
           ('custom', 'taskProgressedToSpecReady', 0, 'startPlanner')`,
        );
        yield* ensureSchema(session, databasePath);
        return {
          globalOverrides: yield* read(
            "SELECT owner_kind, owner_id, prompt_id, template, base_version, enabled FROM global_prompt_overrides ORDER BY owner_kind, prompt_id",
          ),
          workspaceOverrides: yield* read(
            "SELECT workspace_id, owner_kind, owner_id, prompt_id, template, base_version, enabled FROM workspace_prompt_overrides ORDER BY owner_kind, prompt_id",
          ),
          rules: yield* read(
            "SELECT workflow_id, event_id FROM autopilot_rules ORDER BY workflow_id",
          ),
          actions: yield* read(
            "SELECT workflow_id, event_id, position, action_id FROM autopilot_rule_actions ORDER BY workflow_id, position",
          ),
          worktreeRemovalCommands: yield* read(
            "SELECT workspace_id, position, command FROM workspace_before_worktree_removal_commands ORDER BY position",
          ),
          foreignKeyViolations: yield* read("PRAGMA foreign_key_check"),
        };
      }),
    ),
  );

  const specPlanBuild = "openducktor-spec-plan-build";
  expect(result.globalOverrides).toEqual([
    ["role", "build", "instructions", "global build", 1, 1],
    ["workflow", specPlanBuild, "messages.pull_request", "global pull request", 5, 1],
    ["workflow", specPlanBuild, "messages.qa_review", "global kickoff", 3, null],
    ["workflow", specPlanBuild, "workflow.rules", "global guards", 2, 0],
  ]);
  expect(result.workspaceOverrides).toEqual([
    ["ws", "role", "qa", "instructions", "workspace qa", 1, 1],
    ["ws", "workflow", specPlanBuild, "messages.build_git_conflict", "workspace message", 4, 0],
    ["ws", "workflow", specPlanBuild, "messages.pull_request", "workspace pull request", 6, 1],
  ]);
  expect(result.rules).toEqual([
    ["custom", "taskProgressedToSpecReady"],
    [specPlanBuild, "taskProgressedToSpecReady"],
  ]);
  expect(result.worktreeRemovalCommands).toEqual([
    ["ws", 0, "docker compose down"],
    ["ws", 1, "rm -rf .cache"],
  ]);
  expect(result.actions).toEqual([
    ["custom", "taskProgressedToSpecReady", 0, "startPlanner"],
    [specPlanBuild, "taskProgressedToSpecReady", 0, "startPlanner"],
    [specPlanBuild, "taskProgressedToSpecReady", 1, "startBuilder"],
  ]);
  expect(result.foreignKeyViolations).toEqual([]);
});

test("0004 keeps the prompt layers, accepts a new owner kind, and stores naming models", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 3);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0)`,
        );
        yield* run(
          `INSERT INTO global_prompt_overrides (owner_kind, owner_id, prompt_id, template, base_version, enabled)
           VALUES ('workflow', 'custom', 'workflow.rules', 'global rules', 2, 1)`,
        );
        yield* run(
          `INSERT INTO workspace_prompt_appends (workspace_id, owner_kind, owner_id, prompt_id, text, enabled)
           VALUES ('ws', 'role', 'qa', 'instructions', 'workspace qa', 0)`,
        );
        yield* ensureSchema(session, databasePath);
        yield* run(
          `INSERT INTO global_prompt_appends (owner_kind, owner_id, prompt_id, text, enabled)
           VALUES ('feature', 'naming', 'branch-name', 'Use Jira keys.', 1)`,
        );
        yield* run(
          `INSERT INTO workspace_naming_models (workspace_id, runtime_kind, runtime_profile_id, provider_id, model_id, variant)
           VALUES ('ws', 'claude', 'claude', 'anthropic', 'haiku', NULL)`,
        );
        return {
          globalOverrides: yield* read(
            "SELECT owner_kind, owner_id, prompt_id, template FROM global_prompt_overrides",
          ),
          globalAppends: yield* read(
            "SELECT owner_kind, owner_id, prompt_id FROM global_prompt_appends",
          ),
          workspaceAppends: yield* read(
            "SELECT workspace_id, owner_kind, owner_id, prompt_id, text, enabled FROM workspace_prompt_appends",
          ),
          namingModels: yield* read("SELECT workspace_id, model_id FROM workspace_naming_models"),
          foreignKeyViolations: yield* read("PRAGMA foreign_key_check"),
        };
      }),
    ),
  );

  expect(result.globalOverrides).toEqual([
    ["workflow", "custom", "workflow.rules", "global rules"],
  ]);
  expect(result.globalAppends).toEqual([["feature", "naming", "branch-name"]]);
  expect(result.workspaceAppends).toEqual([
    ["ws", "role", "qa", "instructions", "workspace qa", 0],
  ]);
  expect(result.namingModels).toEqual([["ws", "haiku"]]);
  expect(result.foreignKeyViolations).toEqual([]);
});

test("rejects a database whose applied migration differs from the migration files", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");

  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        yield* ensureSchema(session, databasePath);
        yield* session.execute(
          (db) => db.run(sql`UPDATE __drizzle_migrations SET hash = 'changed'`),
          "test.changeHistory",
        );
        return yield* Effect.flip(ensureSchema(session, databasePath));
      }),
    ),
  );

  expect(failure.message).toContain("does not match this OpenDucktor version");
});

test("0006 adds the workflow library, the built-in default workflow, and keeps tasks on it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 3);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        for (const id of ["one", "two"])
          yield* run(
            `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
             VALUES ('${id}', '${id}', '/${id}', 'odt', 'main', 0)`,
          );
        yield* run(
          `INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms)
           VALUES ('one', 'one-1', 'Task', 'open', 'task', 2, 1, 1)`,
        );
        yield* ensureSchema(session, databasePath);
        const tasks = yield* read("SELECT id, workflow_id, workflow_version FROM tasks");
        const tables = yield* read(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'workflow%' ORDER BY name",
        );
        const badMode = yield* Effect.result(
          run("INSERT INTO workflow_availability (workflow_id, mode) VALUES ('flow', 'some')"),
        );
        return { tasks, tables, badMode: badMode._tag };
      }),
    ),
  );

  expect(result.tasks).toEqual([["one-1", "openducktor-spec-plan-build", null]]);
  expect(result.tables).toEqual([
    ["workflow_availability"],
    ["workflow_availability_workspaces"],
    ["workflow_drafts"],
    ["workflow_roles"],
    ["workflow_versions"],
    ["workflows"],
  ]);
  // The rule mode is only or except. No rule means every workspace.
  expect(result.badMode).toBe("Failure");
});

test("0009 removes the display rules of stored workflow steps and keeps the rest", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 8);
  const ruled = { id: "review", kind: "agent", displayRules: [{ when: true, completion: "done" }] };
  const document = (steps: readonly object[]) =>
    JSON.stringify({ definition: { id: "flow", steps }, prompts: [], layout: { boxes: [] } });
  const withRules = document([
    { id: "build", kind: "agent" },
    ruled,
    { id: "approve", kind: "human" },
  ]);
  const withoutRules = document([{ id: "build", kind: "agent" }]);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        for (const id of ["flow", "plain"])
          yield* run(`INSERT INTO workflows (workflow_id, created_at_ms) VALUES ('${id}', 1)`);
        yield* run(
          `INSERT INTO workflow_drafts (workflow_id, updated_at_ms, document_json)
           VALUES ('flow', 1, '${withRules}'), ('plain', 1, '${withoutRules}')`,
        );
        yield* run(
          `INSERT INTO workflow_versions (workflow_id, version, published_at_ms, document_json)
           VALUES ('flow', 1, 1, '${withRules}')`,
        );
        yield* ensureSchema(session, databasePath);
        return {
          drafts: yield* read("SELECT workflow_id, document_json FROM workflow_drafts ORDER BY 1"),
          versions: yield* read("SELECT document_json FROM workflow_versions"),
        };
      }),
    ),
  );

  const migrated = {
    definition: {
      id: "flow",
      steps: [
        { id: "build", kind: "agent" },
        { id: "review", kind: "agent" },
        { id: "approve", kind: "human" },
      ],
    },
    prompts: [],
    layout: { boxes: [] },
  };
  expect(result.drafts.map(([id, json]) => [id, JSON.parse(String(json))])).toEqual([
    ["flow", migrated],
    ["plain", JSON.parse(withoutRules)],
  ]);
  expect(result.drafts[1]?.[1]).toBe(withoutRules);
  expect(result.versions.map(([json]) => JSON.parse(String(json)))).toEqual([migrated]);
});

test("0010 creates runtime_profiles, backfills sessions and defaults, and enforces constraints", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 9);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        yield* run(
          `INSERT INTO agent_runtime_settings (runtime_kind, enabled, executable_path, policy_json)
           VALUES ('codex', 1, '/usr/bin/codex', NULL)`,
        );
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0)`,
        );
        yield* run(
          `INSERT INTO workspace_default_models (workspace_id, runtime_kind, provider_id, model_id)
           VALUES ('ws', 'codex', 'openai', 'gpt-5')`,
        );
        yield* run(
          `INSERT INTO workspace_naming_models (workspace_id, runtime_kind, provider_id, model_id)
           VALUES ('ws', 'claude', 'anthropic', 'haiku')`,
        );
        yield* run(
          `INSERT INTO workspace_role_defaults (workspace_id, role_id, runtime_kind, provider_id, model_id)
           VALUES ('ws', 'build', 'codex', 'openai', 'gpt-5')`,
        );
        yield* run(
          `INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms)
           VALUES ('ws', 'ws-1', 'Task', 'open', 'task', 2, 1, 1)`,
        );
        yield* run(
          `INSERT INTO task_sessions (workspace_id, task_id, position, external_session_id, role, started_at_ms, runtime_kind, working_directory)
           VALUES ('ws', 'ws-1', 0, 'ext-1', 'build', 1000, 'codex', '/repo')`,
        );
        yield* run(
          `INSERT INTO workspace_sessions (workspace_id, id, runtime_kind, external_session_id, execution_kind, working_directory, created_at_ms, updated_at_ms)
           VALUES ('ws', 'chat-1', 'claude', 'ext-chat', 'local_repo_root', '/repo', 1000, 1000)`,
        );
        yield* run(
          `INSERT INTO runtime_handoffs
           (workspace_id, workspace_session_id, working_directory, ordinal, source_runtime, source_session_id, target_runtime, target_session_id, first_message_id, partial_history)
           VALUES ('ws', 'chat-1', '/repo', 0, 'codex', 'ext-src', 'claude', 'ext-chat', 'msg-1', 0)`,
        );
        yield* ensureSchema(session, databasePath);

        const defaultRemoval = yield* Effect.result(
          run("UPDATE runtime_profiles SET removed_at_ms = 123, enabled = 0 WHERE id = 'codex'"),
        );
        // Add a second codex profile, verify same-kind handoff works, then soft-delete and reuse name.
        yield* run(
          `INSERT INTO runtime_profiles (id, runtime_kind, name, enabled, executable_path, created_at_ms)
           VALUES ('codex-work', 'codex', 'Work', 1, '/usr/bin/codex', 2000)`,
        );
        const dupName = yield* Effect.result(
          run(
            `INSERT INTO runtime_profiles (id, runtime_kind, name, enabled, executable_path, created_at_ms)
             VALUES ('codex-work-2', 'codex', 'work', 1, '/usr/bin/codex', 2001)`,
          ),
        );
        yield* run(
          "UPDATE runtime_profiles SET removed_at_ms = 3000, enabled = 0 WHERE id = 'codex-work'",
        );
        yield* run(
          `INSERT INTO runtime_profiles (id, runtime_kind, name, enabled, executable_path, created_at_ms)
           VALUES ('codex-work-2', 'codex', 'Work', 1, '/usr/bin/codex', 3001)`,
        );
        yield* run(
          `INSERT INTO runtime_handoffs
           (workspace_id, workspace_session_id, working_directory, ordinal, source_runtime, source_runtime_profile_id, source_session_id, target_runtime, target_runtime_profile_id, target_session_id, first_message_id, partial_history)
           VALUES ('ws', 'chat-1', '/repo', 1, 'codex', 'codex', 'ext-2', 'codex', 'codex-work-2', 'ext-3', 'msg-2', 0)`,
        );

        return {
          profiles: yield* read(
            "SELECT id, runtime_kind, name, enabled, executable_path, removed_at_ms FROM runtime_profiles ORDER BY id",
          ),
          defaultModels: yield* read(
            "SELECT runtime_kind, runtime_profile_id FROM workspace_default_models",
          ),
          namingModels: yield* read(
            "SELECT runtime_kind, runtime_profile_id FROM workspace_naming_models",
          ),
          roleDefaults: yield* read(
            "SELECT role_id, runtime_kind, runtime_profile_id FROM workspace_role_defaults",
          ),
          taskSessions: yield* read(
            "SELECT external_session_id, runtime_kind, runtime_profile_id FROM task_sessions",
          ),
          workspaceSessions: yield* read(
            "SELECT id, runtime_kind, runtime_profile_id FROM workspace_sessions",
          ),
          handoffs: yield* read(
            "SELECT ordinal, source_runtime_profile_id, target_runtime_profile_id FROM runtime_handoffs ORDER BY ordinal",
          ),
          defaultRemoval: defaultRemoval._tag,
          dupName: dupName._tag,
          foreignKeys: yield* read("PRAGMA foreign_key_check"),
        };
      }),
    ),
  );

  expect(result.defaultRemoval).toBe("Failure");
  expect(result.dupName).toBe("Failure");
  expect(result.foreignKeys).toEqual([]);
  expect(result.profiles).toEqual([
    ["antigravity", "antigravity", "Antigravity", 0, "", null],
    ["claude", "claude", "Claude", 0, "", null],
    ["codex", "codex", "Codex", 1, "/usr/bin/codex", null],
    ["codex-work", "codex", "Work", 0, "/usr/bin/codex", 3000],
    ["codex-work-2", "codex", "Work", 1, "/usr/bin/codex", null],
    ["opencode", "opencode", "OpenCode", 0, "", null],
  ]);
  expect(result.defaultModels).toEqual([["codex", "codex"]]);
  expect(result.namingModels).toEqual([["claude", "claude"]]);
  expect(result.roleDefaults).toEqual([["build", "codex", "codex"]]);
  expect(result.taskSessions).toEqual([["ext-1", "codex", "codex"]]);
  expect(result.workspaceSessions).toEqual([["chat-1", "claude", "claude"]]);
  expect(result.handoffs).toEqual([
    [0, "codex", "claude"],
    [1, "codex", "codex-work-2"],
  ]);
});

test("0012 lets the default action name any action and keeps the workspaces and their rows", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 11);

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.run");
        const read = (query: string) =>
          session.execute((db) => db.values(sql.raw(query)), "test.read");
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, branch_prefix, default_target_branch, closed, shared_files_trusted_repo_path)
           VALUES ('ws', 'Workspace', '/repo', 'odt', 'main', 0, '/repo')`,
        );
        yield* run(
          `INSERT INTO workspace_actions (workspace_id, action_id, position, icon, name, command, run_on_worktree_create, wait_before_agent_start)
           VALUES ('ws', 'dev', 0, 'play', 'Dev', 'bun run dev', 0, 0)`,
        );
        yield* run("UPDATE workspaces SET default_action_id = 'dev'");
        yield* run(
          "INSERT INTO workspace_copy_paths (workspace_id, position, path) VALUES ('ws', 0, '.env')",
        );
        yield* ensureSchema(session, databasePath);
        const kept = yield* read(
          "SELECT default_action_id, shared_files_trusted_repo_path FROM workspaces",
        );
        yield* run("UPDATE workspaces SET default_action_id = 'repository-action'");
        return {
          kept,
          defaults: yield* read("SELECT default_action_id FROM workspaces"),
          actions: yield* read("SELECT action_id FROM workspace_actions"),
          paths: yield* read("SELECT path FROM workspace_copy_paths"),
          index: yield* read(
            "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_workspaces_repo_path'",
          ),
          foreignKeys: yield* read("PRAGMA foreign_key_check"),
        };
      }),
    ),
  );

  expect(result).toEqual({
    kept: [["dev", "/repo"]],
    defaults: [["repository-action"]],
    actions: [["dev"]],
    paths: [[".env"]],
    index: [["idx_workspaces_repo_path"]],
    foreignKeys: [],
  });
});
