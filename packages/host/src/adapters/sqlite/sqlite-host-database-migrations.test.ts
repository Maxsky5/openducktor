import type { SideChatCopy } from "../../ports/side-chat-store-port";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { readSideChatLinks } from "./sqlite-side-chat-links";
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { openSqliteDrizzleConnection } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import { ensureSchema, withAttachedRunnerStore } from "./sqlite-host-database-migrations";
import { type HostDatabaseSession, hostDatabaseSchema } from "./sqlite-host-database-schema";
import { applyMigrations } from "./sqlite-migrations";
import { resolveRunnerStorePath } from "./runner-store/sqlite-runner-store-connection";
import { prepareTestRunnerStore } from "./sqlite-task-store-test-support";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const cleanups = new Set<() => Promise<void>>();
afterEach(async () => {
  await Promise.all(Array.from(cleanups, (cleanup) => cleanup()));
  cleanups.clear();
});

/** Migrates as the host connection does: it prepares the runner store next to the database first. */
const ensureHostSchema = (session: HostDatabaseSession, databasePath: string) => {
  const runnerStorePath = resolveRunnerStorePath(path.dirname(databasePath));
  return prepareTestRunnerStore(runnerStorePath).pipe(
    Effect.andThen(ensureSchema(session, databasePath, runnerStorePath)),
  );
};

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
        yield* ensureHostSchema(session, databasePath);
        yield* run(
          `INSERT INTO workspaces (workspace_id, workspace_name, branch_prefix, default_target_branch, closed)
           VALUES ('ws', 'Workspace', 'odt', 'main', 0)`,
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
          yield* ensureHostSchema(session, databasePath);
          yield* ensureHostSchema(session, databasePath);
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
        yield* ensureHostSchema(session, databasePath);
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
  expect(result.worktreeRemovalCommands).toEqual([]);
  const runner = new Database(resolveRunnerStorePath(directory), { readonly: true });
  try {
    expect(
      runner
        .query("SELECT workspace_id, local_before_removal_json FROM runner_workspace_overrides")
        .values(),
    ).toEqual([["ws", JSON.stringify(["docker compose down", "rm -rf .cache"])]]);
  } finally {
    runner.close();
  }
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
        yield* ensureHostSchema(session, databasePath);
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
        yield* ensureHostSchema(session, databasePath);
        yield* session.execute(
          (db) => db.run(sql`UPDATE __drizzle_migrations SET hash = 'changed'`),
          "test.changeHistory",
        );
        return yield* Effect.flip(ensureHostSchema(session, databasePath));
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
        yield* ensureHostSchema(session, databasePath);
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
        yield* ensureHostSchema(session, databasePath);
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
  // 0015 moves runtime_profiles to the runner store, so this test stops at 0010.
  const migratedFolder = await copyMigrationsUpTo(directory, 10);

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
        yield* applyMigrations(session, migratedFolder, databasePath, "exact");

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
  // 0015 moves the trust and the folder of a workspace to the runner store, so this test stops at 0012.
  const migratedFolder = await copyMigrationsUpTo(directory, 12);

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
        yield* applyMigrations(session, migratedFolder, databasePath, "exact");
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

/** Reads rows of the runner store file with a separate connection. */
const readRunnerStore = (runnerStorePath: string, query: string) => {
  const database = new Database(runnerStorePath, { readonly: true });
  try {
    return database.query(query).values();
  } finally {
    database.close();
  }
};

/**
 * Fills a database at migration 0014 with machine-local values of two workspaces, session MCP
 * overrides, and a saved message queue of each session.
 */
const seedRunnerSplitSource = (
  run: (query: string) => Effect.Effect<unknown, unknown>,
  customWorktreeBase: string,
) =>
  Effect.gen(function* () {
    yield* run(
      `INSERT INTO workspaces (workspace_id, workspace_name, repo_path, worktree_base_path, branch_prefix, default_target_branch, closed, shared_files_trusted_repo_path, shared_files_trusted_commands_digest)
       VALUES ('one', 'One', '/repos/one', '${customWorktreeBase}', 'odt', 'main', 0, '/repos/one', 'digest-one'),
              ('two', 'Two', '/repos/two', NULL, 'odt', 'main', 1, NULL, NULL)`,
    );
    yield* run(
      `INSERT INTO workspace_removals (workspace_id, remove_task_worktrees, phase, pending_worktree_path)
       VALUES ('two', 1, 'worktrees', '/worktrees/two/stopped')`,
    );
    for (const [workspaceId, taskId] of [
      ["one", "one-session"],
      ["one", "one-claim"],
      ["one", "one-folder"],
      ["one", "one-default-folder"],
      ["one", "one-none"],
      ["two", "two-folder"],
      ["two", "two-chat"],
    ])
      yield* run(
        `INSERT INTO tasks (workspace_id, id, title, status, issue_type, priority, created_at_ms, updated_at_ms)
         VALUES ('${workspaceId}', '${taskId}', 'Task', 'open', 'task', 2, 1, 1)`,
      );
    yield* run(
      `INSERT INTO task_branch_claims (workspace_id, task_id, branch_name)
       VALUES ('one', 'one-claim', 'odt/one-claim'), ('one', 'one-claim', 'odt/one-claim-2')`,
    );
    yield* run(
      "UPDATE runtime_profiles SET enabled = 1, executable_path = '/bin/codex' WHERE id = 'codex'",
    );
    yield* run(
      `INSERT INTO runtime_profiles (id, runtime_kind, name, enabled, executable_path, login_folder, arguments_json, environment_json, created_at_ms, removed_at_ms)
       VALUES ('codex-work', 'codex', 'Work', 0, '/bin/codex-work', '/logins/work', '["--fast"]', '[{"name":"A","value":"1"}]', 5, 9)`,
    );
    yield* run(
      `INSERT INTO task_sessions (workspace_id, task_id, position, external_session_id, role, started_at_ms, runtime_kind, runtime_profile_id, working_directory, mcp_server_overrides)
       VALUES ('one', 'one-session', 0, 'ext-task', 'build', 1000, 'codex', 'codex', '/repos/one', '{"github":false}')`,
    );
    yield* run(
      `INSERT INTO workspace_sessions (workspace_id, id, runtime_kind, runtime_profile_id, external_session_id, execution_kind, working_directory, created_at_ms, updated_at_ms, mcp_server_overrides)
       VALUES ('two', 'chat-1', 'claude', 'claude', 'ext-chat', 'local_repo_root', '/repos/two', 1000, 1000, '{"linear":true}')`,
    );
    yield* run(
      `INSERT INTO session_message_queues (workspace_id, runtime_kind, working_directory, external_session_id, owner_kind, task_id, task_role, workspace_session_id, pause_cause, pause_detail, updated_at_ms)
       VALUES ('one', 'codex', '/repos/one', 'ext-task', 'workflow', 'one-session', 'build', NULL, 'stopped', NULL, 1000),
              ('two', 'claude', '/repos/two', 'ext-chat', 'repository', NULL, NULL, 'chat-1', NULL, NULL, 1000)`,
    );
    yield* run(
      `INSERT INTO session_message_queue_entries (submission_id, workspace_id, runtime_kind, working_directory, external_session_id, position, queued_at, state, parts_json)
       VALUES ('queued-task', 'one', 'codex', '/repos/one', 'ext-task', 0, '2026-12-01T10:00:00.000Z', 'queued', '[{"kind":"text","text":"Fix the review"}]'),
              ('queued-chat', 'two', 'claude', '/repos/two', 'ext-chat', 0, '2026-12-01T10:00:00.000Z', 'acceptance_unknown', '[{"kind":"text","text":"Continue"}]')`,
    );
    yield* run(
      `INSERT INTO runtime_handoffs
       (workspace_id, workspace_session_id, working_directory, ordinal, source_runtime, source_runtime_profile_id, source_session_id, target_runtime, target_runtime_profile_id, target_session_id, first_message_id, partial_history)
       VALUES ('two', 'chat-1', '/repos/two', 0, 'codex', 'codex', 'ext-src', 'claude', 'claude', 'ext-chat', 'msg-1', 0)`,
    );
  });

test("0015 moves the machine-local values to the runner store and keeps the session overrides and queues", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const runnerStorePath = resolveRunnerStorePath(directory);
  const initialFolder = await copyMigrationsUpTo(directory, 14);
  const customWorktreeBase = path.join(directory, "custom-worktrees");
  // A task folder counts only under the effective worktree base of its workspace.
  await mkdir(path.join(customWorktreeBase, "one-folder"), { recursive: true });
  await mkdir(path.join(directory, "worktrees", "one", "one-default-folder"), { recursive: true });
  await mkdir(path.join(directory, "worktrees", "two", "two-folder"), { recursive: true });

  const host = await Effect.runPromise(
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
        yield* seedRunnerSplitSource(run, customWorktreeBase);
        yield* ensureHostSchema(session, databasePath);
        return {
          runners: yield* read("SELECT runner_id FROM runners"),
          tasks: yield* read("SELECT id, runner_id FROM tasks ORDER BY id"),
          taskSessions: yield* read("SELECT external_session_id, runner_id FROM task_sessions"),
          workspaceSessions: yield* read("SELECT id, runner_id FROM workspace_sessions"),
          handoffs: yield* read("SELECT target_session_id, runner_id FROM runtime_handoffs"),
          taskSessionOverrides: yield* read(
            "SELECT external_session_id, mcp_server_overrides FROM task_sessions",
          ),
          workspaceSessionOverrides: yield* read(
            "SELECT id, mcp_server_overrides FROM workspace_sessions",
          ),
          queues: yield* read(
            "SELECT workspace_id, external_session_id, owner_kind, task_id, workspace_session_id, pause_cause FROM session_message_queues ORDER BY workspace_id",
          ),
          queueEntries: yield* read(
            "SELECT submission_id, workspace_id, state, parts_json FROM session_message_queue_entries ORDER BY submission_id",
          ),
          workspaces: yield* read(
            "SELECT workspace_id, workspace_name, closed FROM workspaces ORDER BY workspace_id",
          ),
          removals: yield* read("SELECT workspace_id, phase FROM workspace_removals"),
          movedTables: yield* read(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('task_branch_claims', 'runtime_profiles')",
          ),
          workspaceColumns: yield* read(
            "SELECT name FROM pragma_table_info('workspaces') WHERE name IN ('repo_path', 'worktree_base_path', 'shared_files_trusted_repo_path', 'shared_files_trusted_commands_digest')",
          ),
          foreignKeys: yield* read("PRAGMA foreign_key_check"),
        };
      }),
    ),
  );

  expect(host).toEqual({
    runners: [[TEST_RUNNER_ID]],
    tasks: [
      ["one-claim", TEST_RUNNER_ID],
      ["one-default-folder", null],
      ["one-folder", TEST_RUNNER_ID],
      ["one-none", null],
      ["one-session", TEST_RUNNER_ID],
      ["two-chat", null],
      ["two-folder", TEST_RUNNER_ID],
    ],
    taskSessions: [["ext-task", TEST_RUNNER_ID]],
    workspaceSessions: [["chat-1", TEST_RUNNER_ID]],
    handoffs: [["ext-chat", TEST_RUNNER_ID]],
    taskSessionOverrides: [["ext-task", '{"github":false}']],
    workspaceSessionOverrides: [["chat-1", '{"linear":true}']],
    queues: [
      ["one", "ext-task", "workflow", "one-session", null, "stopped"],
      ["two", "ext-chat", "repository", null, "chat-1", null],
    ],
    queueEntries: [
      ["queued-chat", "two", "acceptance_unknown", '[{"kind":"text","text":"Continue"}]'],
      ["queued-task", "one", "queued", '[{"kind":"text","text":"Fix the review"}]'],
    ],
    workspaces: [
      ["one", "One", 0],
      ["two", "Two", 1],
    ],
    removals: [["two", "worktrees"]],
    movedTables: [],
    workspaceColumns: [],
    foreignKeys: [],
  });
  expect(
    readRunnerStore(
      runnerStorePath,
      "SELECT workspace_id, repo_path, worktree_base_path, trusted_repo_path, trusted_commands_digest, pending_removal_worktree_path FROM checkouts ORDER BY workspace_id",
    ),
  ).toEqual([
    ["one", "/repos/one", customWorktreeBase, "/repos/one", "digest-one", null],
    ["two", "/repos/two", null, null, null, "/worktrees/two/stopped"],
  ]);
  expect(
    readRunnerStore(
      runnerStorePath,
      "SELECT workspace_id, task_id, branch_name FROM task_branch_claims ORDER BY branch_name",
    ),
  ).toEqual([
    ["one", "one-claim", "odt/one-claim"],
    ["one", "one-claim", "odt/one-claim-2"],
  ]);
  expect(
    readRunnerStore(
      runnerStorePath,
      "SELECT id, runtime_kind, name, enabled, executable_path, login_folder, arguments_json, environment_json, created_at_ms, removed_at_ms FROM runtime_profiles ORDER BY id",
    ),
  ).toEqual([
    ["antigravity", "antigravity", "Antigravity", 0, "", null, "[]", "[]", 0, null],
    ["claude", "claude", "Claude", 0, "", null, "[]", "[]", 0, null],
    ["codex", "codex", "Codex", 1, "/bin/codex", null, "[]", "[]", 0, null],
    [
      "codex-work",
      "codex",
      "Work",
      0,
      "/bin/codex-work",
      "/logins/work",
      '["--fast"]',
      '[{"name":"A","value":"1"}]',
      5,
      9,
    ],
    ["opencode", "opencode", "OpenCode", 0, "", null, "[]", "[]", 0, null],
  ]);
});

test("a failed 0015 migration rolls back the host database and the runner store", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const runnerStorePath = resolveRunnerStorePath(directory);
  const initialFolder = await copyMigrationsUpTo(directory, 14);
  await Effect.runPromise(prepareTestRunnerStore(runnerStorePath));
  // The migration replaces every checkout, so a kept row shows that the runner store rolled back.
  const store = new Database(runnerStorePath);
  store.run("INSERT INTO checkouts (workspace_id, repo_path) VALUES ('earlier', '/repos/earlier')");
  store.close();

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
        yield* seedRunnerSplitSource(run, path.join(directory, "custom-worktrees"));
        // A broken reference makes the foreign key check at the end of the migration fail.
        yield* run("PRAGMA foreign_keys = OFF");
        yield* run(
          "INSERT INTO task_labels (workspace_id, task_id, position, label) VALUES ('one', 'missing', 0, 'orphan')",
        );
        yield* run("PRAGMA foreign_keys = ON");
        const failure = yield* Effect.flip(ensureHostSchema(session, databasePath));
        return {
          failure: failure.message,
          migrations: yield* read("SELECT COUNT(*) FROM __drizzle_migrations"),
          workspaces: yield* read(
            "SELECT workspace_id, repo_path, shared_files_trusted_repo_path FROM workspaces ORDER BY workspace_id",
          ),
          claims: yield* read("SELECT branch_name FROM task_branch_claims ORDER BY branch_name"),
          runnersTable: yield* read(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'runners'",
          ),
          taskSessionColumns: yield* read(
            "SELECT name FROM pragma_table_info('task_sessions') WHERE name = 'runner_id'",
          ),
        };
      }),
    ),
  );

  expect(result).toEqual({
    failure: expect.stringContaining("broken reference"),
    migrations: [[15]],
    workspaces: [
      ["one", "/repos/one", "/repos/one"],
      ["two", "/repos/two", null],
    ],
    claims: [["odt/one-claim"], ["odt/one-claim-2"]],
    runnersTable: [],
    taskSessionColumns: [],
  });
  expect(readRunnerStore(runnerStorePath, "SELECT workspace_id, repo_path FROM checkouts")).toEqual(
    [["earlier", "/repos/earlier"]],
  );
  expect(readRunnerStore(runnerStorePath, "SELECT COUNT(*) FROM runtime_profiles")).toEqual([[0]]);
});

test("an unreadable worktree base stops 0015 with the folder to correct", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
  // Two links to each other make a folder that no read resolves. A folder mode cannot deny a read
  // on Windows.
  const customWorktreeBase = path.join(directory, "custom-worktrees");
  const loop = path.join(directory, "loop");
  await symlink(loop, customWorktreeBase, "junction");
  await symlink(customWorktreeBase, loop, "junction");
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const initialFolder = await copyMigrationsUpTo(directory, 14);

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
        yield* applyMigrations(session, initialFolder, databasePath, "exact");
        yield* seedRunnerSplitSource(run, customWorktreeBase);
        const failure = yield* Effect.flip(ensureHostSchema(session, databasePath));
        return {
          failure: failure.message,
          migrations: yield* session.execute(
            (db) => db.values(sql`SELECT COUNT(*) FROM __drizzle_migrations`),
            "test.read",
          ),
        };
      }),
    ),
  );

  expect(result).toEqual({
    failure: expect.stringContaining(`Cannot read the worktree folder ${customWorktreeBase}.`),
    migrations: [[15]],
  });
});

test.each(["current", "runner preview"])(
  "an upgraded %s server starts without the runner store",
  async (source) => {
    const directory = await mkdtemp(path.join(tmpdir(), "odt-host-migration-"));
    cleanups.add(() => rm(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, "database.sqlite");
    const runnerStorePath = resolveRunnerStorePath(directory);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { session } = yield* openSqliteDrizzleConnection({
            databasePath,
            configureWal: false,
            configureHostDatabase: true,
            config: { schema: hostDatabaseSchema },
          });
          yield* ensureHostSchema(session, databasePath);
          yield* Effect.promise(() => rm(runnerStorePath));
          if (source === "runner preview") {
            // Recreate the preview that applied remote runners before the session pull request columns.
            const run = (query: ReturnType<typeof sql>) =>
              session.execute((db) => db.run(query), "test.restorePreview");
            yield* run(sql`ALTER TABLE workspace_sessions DROP COLUMN pull_request`);
            yield* run(sql`ALTER TABLE workspace_sessions DROP COLUMN pull_request_merge_action`);
            yield* run(
              sql`ALTER TABLE host_settings DROP COLUMN session_pull_request_merge_action`,
            );
            yield* run(sql`DELETE FROM __drizzle_migrations WHERE created_at = 1797887758636`);
            yield* run(
              sql`UPDATE __drizzle_migrations SET created_at = 1797782400000 WHERE created_at = (SELECT MAX(created_at) FROM __drizzle_migrations)`,
            );
          }
          yield* ensureSchema(session, databasePath, runnerStorePath);
          yield* session.execute(
            (db) =>
              db.values(
                sql`SELECT pull_request, pull_request_merge_action FROM workspace_sessions`,
              ),
            "test.checkSessionColumns",
          );
          yield* ensureSchema(session, databasePath, runnerStorePath);
        }),
      ),
    );

    expect(await Bun.file(runnerStorePath).exists()).toBe(false);
  },
);

const withSideChatDatabase = async <A, E>(
  use: (
    session: HostDatabaseSession,
    databasePath: string,
    runnerStorePath: string,
  ) => Effect.Effect<A, E>,
) => {
  const directory = await mkdtemp(path.join(tmpdir(), "odt-host-side-chats-"));
  cleanups.add(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "database.sqlite");
  const runnerStorePath = resolveRunnerStorePath(directory);
  const old = await copyMigrationsUpTo(directory, 14);
  const split = await copyMigrationsUpTo(directory, 19);
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { session } = yield* openSqliteDrizzleConnection({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema: hostDatabaseSchema },
        });
        const run = (query: string) => session.execute((db) => db.run(sql.raw(query)), "test.seed");
        yield* applyMigrations(session, old, databasePath, "exact");
        yield* seedRunnerSplitSource(run, path.join(directory, "custom-worktrees"));
        yield* prepareTestRunnerStore(runnerStorePath);
        yield* run(
          "CREATE TEMP TABLE runner_split_task_worktrees (workspace_id TEXT NOT NULL, task_id TEXT NOT NULL)",
        );
        yield* withAttachedRunnerStore(session, runnerStorePath, () =>
          applyMigrations(session, split, databasePath, "exact"),
        );
        return yield* use(session, databasePath, runnerStorePath);
      }),
    ),
  );
};

test("0020 keeps side chats, queue evidence, trust, and delegation on deleted native sessions", async () => {
  const first = {
    runtimeKind: "codex" as const,
    externalSessionId: "ext-task",
    workingDirectory: "/repos/one",
  };
  const task = {
    kind: "task_session" as const,
    workspaceId: "one",
    taskId: "one-session",
    role: "build",
    first,
  };
  const child = { ...task, first: { ...first, externalSessionId: "child-task" } };
  const parentChat = {
    kind: "workspace_session" as const,
    workspaceId: "two",
    sessionId: "chat-1",
  };
  const childChat = { ...parentChat, sessionId: "child-chat" };
  const receipt: SideChatCopy = {
    partialHistory: false,
    context: { member: child.first, prefix: { version: 1, utf8Bytes: 73, digest: "a".repeat(64) } },
  };
  const boundary: SideChatCopy = {
    partialHistory: true,
    context: {
      source: {
        runtimeKind: "claude",
        externalSessionId: "ext-chat",
        workingDirectory: "/repos/two",
      },
      throughMessageId: "last",
      visibleBytes: 14,
      digest: "previous",
    },
  };
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      const run = (query: ReturnType<typeof sql>) =>
        session.execute((db) => db.run(query), "test.seed");
      const read = (query: string) =>
        session.execute((db) => db.values(sql.raw(query)), "test.verify");
      yield* run(sql`INSERT INTO task_sessions (workspace_id,task_id,position,external_session_id,role,started_at_ms,runtime_kind,runtime_profile_id,runner_id,working_directory)
     VALUES ('one','one-session',1,'child-task','build',1002,'codex','codex',${TEST_RUNNER_ID},'/repos/one')`);
      yield* run(sql`INSERT INTO workspace_sessions (workspace_id,id,runtime_kind,runtime_profile_id,runner_id,external_session_id,execution_kind,working_directory,created_at_ms,updated_at_ms)
      VALUES ('two','child-chat','claude','claude',${TEST_RUNNER_ID},'child-native','local_repo_root','/repos/two',1001,1002)`);
      yield* run(sql`INSERT INTO side_chats(workspace_id,id,parent_key,child_key,workspace_session_id,task_id,task_role,task_title,first_message_id,copy) VALUES
      ('one','saved-title',${handoffChatKey(task)},${handoffChatKey(child)},NULL,'one-session','build','Keep title','first',${JSON.stringify(receipt)}),
      ('two','copying',${handoffChatKey(parentChat)},${handoffChatKey(childChat)},'child-chat',NULL,NULL,NULL,NULL,${JSON.stringify(boundary)})`);
      yield* run(sql`INSERT INTO session_message_queues(workspace_id,runtime_kind,working_directory,external_session_id,owner_kind,workspace_session_id,updated_at_ms)
      VALUES ('two','claude','/repos/two','child-native','repository','child-chat',1002)`);
      yield* run(sql`INSERT INTO session_message_queue_entries(submission_id, workspace_id, runtime_kind, working_directory, external_session_id, position, queued_at, state, parts_json,unknown_message_id)
      VALUES ('child-question','two','claude','/repos/two','child-native',0,'2026-12-01T10:00:00.000Z','acceptance_unknown','[{"kind":"text","text":"Question"}]','pending')`);
      yield* run(sql`INSERT INTO agent_session_turns(workspace_id,runtime_kind,external_session_id,user_message_id,user_message_hash,started_at_ms,delegation)
      VALUES('one','codex','no-longer-present','input','hash',2150,'{"runId":"child-run"}')`);
      yield* run(sql`INSERT INTO workspace_actions(workspace_id,action_id,position,icon,name,command,run_on_worktree_create,wait_before_agent_start) VALUES
      ('one','shared',0,'play','Server','bun run build',0,0),('one','local',1,'play','Local','bun run dev',0,0)`);
      yield* run(sql`UPDATE workspaces SET default_action_id='local' WHERE workspace_id='one'`);
      yield* run(sql`INSERT INTO workspace_shared_setting_overrides(workspace_id,setting_key)
      VALUES ('one','["actions","shared"]'), ('one','["beforeWorktreeRemoval"]')`);
      yield* ensureSchema(session, dbPath, runnerPath, true);
      expect(yield* read("PRAGMA foreign_key_check")).toEqual([]);
      expect(yield* read("SELECT runner_id,kind,display_name FROM runners")).toEqual([
        [TEST_RUNNER_ID, "embedded", "Embedded runner"],
      ]);
      expect(
        yield* read(
          "SELECT runner_id,external_session_id,json_extract(delegation,'$.runId') FROM agent_session_turns",
        ),
      ).toEqual([[TEST_RUNNER_ID, "no-longer-present", "child-run"]]);
      expect(
        yield* read(
          "SELECT runner_id, state,unknown_message_id FROM session_message_queue_entries WHERE submission_id='child-question'",
        ),
      ).toEqual([[TEST_RUNNER_ID, "acceptance_unknown", "pending"]]);
      expect(yield* readSideChatLinks(session, { workspaceId: "one" })).toEqual([
        {
          workspaceId: "one",
          id: "saved-title",
          parent: task,
          child,
          taskTitle: "Keep title",
          firstMessageId: "first",
          copy: receipt,
        },
      ]);
      expect(yield* readSideChatLinks(session, { workspaceId: "two" })).toEqual([
        {
          workspaceId: "two",
          id: "copying",
          parent: parentChat,
          child: childChat,
          firstMessageId: null,
          copy: boundary,
        },
      ]);
      expect(yield* read("SELECT action_id FROM workspace_actions")).toEqual([["shared"]]);
      expect(
        readRunnerStore(
          runnerPath,
          "SELECT local_default_action_id,json_extract(local_actions_json,'$[0].position'),local_before_removal_json,local_copy_paths_json FROM runner_workspace_overrides WHERE workspace_id='one'",
        ),
      ).toEqual([["local", 1, null, "[]"]]);
      expect(
        readRunnerStore(
          runnerPath,
          "SELECT trusted_commands_digest,trust_declined FROM checkouts WHERE workspace_id='one'",
        ),
      ).toEqual([["digest-one", 0]]);
      yield* run(sql`DELETE FROM tasks WHERE id='one-session'`);
      expect(yield* read("SELECT id FROM side_chats")).toEqual([["copying"]]);
      yield* run(sql`DELETE FROM workspace_sessions WHERE id='child-chat'`);
      expect(yield* read("SELECT id FROM side_chats")).toEqual([]);
      expect(
        yield* read(
          "SELECT count(*) FROM session_message_queue_entries WHERE submission_id='child-question'",
        ),
      ).toEqual([[0]]);
    }),
  );
});

test("0020 aligns queue and entry paths with the saved session identity", async () => {
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      const taskPath = "/repos/one/";
      const chatPath = "C:\\Repos\\Two";
      yield* session.execute(
        (db) =>
          db.run(
            sql`UPDATE task_sessions SET working_directory=${taskPath} WHERE task_id='one-session'`,
          ),
        "test.taskAlias",
      );
      yield* session.execute(
        (db) =>
          db.run(
            sql`UPDATE workspace_sessions SET working_directory=${chatPath} WHERE id='chat-1'`,
          ),
        "test.chatAlias",
      );
      yield* session.transaction("test.chatQueue", (tx) =>
        Effect.gen(function* () {
          yield* tx.execute((db) => db.run(sql`PRAGMA defer_foreign_keys=ON`), "test.defer");
          yield* tx.execute(
            (db) =>
              db.run(
                sql`UPDATE session_message_queues SET working_directory='c:/repos/two/' WHERE workspace_id='two'`,
              ),
            "test.queue",
          );
          yield* tx.execute(
            (db) =>
              db.run(
                sql`UPDATE session_message_queue_entries SET working_directory='c:/repos/two/' WHERE workspace_id='two'`,
              ),
            "test.entry",
          );
        }),
      );
      yield* ensureSchema(session, dbPath, runnerPath);
      const rows = yield* session.execute(
        (db) =>
          db.values(sql`SELECT q.working_directory, e.working_directory, e.submission_id,e.state
      FROM session_message_queues q JOIN session_message_queue_entries e USING(runner_id,workspace_id,runtime_kind,external_session_id,working_directory)
      ORDER BY q.workspace_id`),
        "test.matched",
      );
      expect(rows).toEqual([
        [taskPath, taskPath, "queued-task", "queued"],
        [chatPath, chatPath, "queued-chat", "acceptance_unknown"],
      ]);
    }),
  );
});

test("0020 refuses to combine two saved queues at one session path", async () => {
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      yield* session.execute(
        (db) =>
          db.run(sql`INSERT INTO session_message_queues(workspace_id,runtime_kind,working_directory,external_session_id,owner_kind,task_id,task_role,updated_at_ms)
      VALUES ('one','codex','/repos/one/','ext-task','workflow','one-session','build',1002)`),
        "test.duplicate",
      );
      const error = yield* Effect.flip(ensureSchema(session, dbPath, runnerPath));
      expect(error.message).toContain("queue ext-task in workspace one");
      expect(
        yield* session.execute(
          (db) =>
            db.values(sql`SELECT count(*) FROM session_message_queues WHERE workspace_id='one'`),
          "test.retained",
        ),
      ).toEqual([[2]]);
    }),
  );
});

test.each([
  [
    "has no matching session",
    sql`UPDATE task_sessions SET external_session_id='changed' WHERE task_id='one-session'`,
  ],
  [
    "differs by case on a POSIX path",
    sql`UPDATE task_sessions SET working_directory='/repos/ONE' WHERE task_id='one-session'`,
  ],
  [
    "matches two sessions at the same normalized path",
    sql`INSERT INTO task_sessions (workspace_id,task_id,position,external_session_id,role,started_at_ms,runtime_kind,runtime_profile_id,runner_id,working_directory)
       VALUES ('one','one-session',1,'ext-task','build',1002,'codex','codex',${TEST_RUNNER_ID},'/repos/one/')`,
  ],
] as const)("0020 stops before moving settings when a queue %s", async (_, change) => {
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      yield* session.execute((db) => db.run(change), "test.loseQueueOwner");
      const error = yield* Effect.flip(ensureSchema(session, dbPath, runnerPath));
      expect(error.message).toContain("queue ext-task in workspace one");
      expect(
        yield* session.execute(
          (db) => db.values(sql`SELECT COUNT(*) FROM __drizzle_migrations`),
          "test.history",
        ),
      ).toEqual([[20]]);
      expect(
        readRunnerStore(runnerPath, "SELECT COUNT(*) FROM runner_workspace_overrides"),
      ).toEqual([[0]]);
    }),
  );
});

test("0020 refuses the runner database of another installation", async () => {
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      const other = path.join(path.dirname(dbPath), "other-runner.sqlite");
      yield* withAttachedRunnerStore(session, other, () => Effect.void);
      const error = yield* Effect.flip(ensureSchema(session, dbPath, other));
      expect(error.message).toContain(TEST_RUNNER_ID);
      expect(error.message).toContain("Restore the matching database.sqlite and runner.sqlite");
      yield* ensureSchema(session, dbPath, runnerPath);
      expect(
        yield* session.execute(
          (db) => db.values(sql`SELECT COUNT(*) FROM workspace_runners`),
          "test.bindings",
        ),
      ).toEqual([[2]]);
    }),
  );
});

test("0020 refuses an old database with the runner store of a later upgrade", async () => {
  await withSideChatDatabase((session, dbPath, runnerPath) =>
    Effect.gen(function* () {
      yield* withAttachedRunnerStore(session, runnerPath, () =>
        session.execute(
          (db) =>
            db.run(
              sql`INSERT INTO runner.runner_workspace_overrides (workspace_id, environment_json) VALUES ('one', '{}')`,
            ),
          "test.laterUpgrade",
        ),
      );
      const error = yield* Effect.flip(ensureSchema(session, dbPath, runnerPath));
      expect(error.message).toContain("already has the repository settings of a later upgrade");
      expect(error.message).toContain("Restore the matching database.sqlite and runner.sqlite");
      expect(
        yield* session.execute(
          (db) => db.values(sql`SELECT COUNT(*) FROM __drizzle_migrations`),
          "test.history",
        ),
      ).toEqual([[20]]);
    }),
  );
});
