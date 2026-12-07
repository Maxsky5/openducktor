# Host database

OpenDucktor stores shared workspace data and execution settings in `<config-root>/database.sqlite`. [ADR 0013](adr/0013-use-one-host-database-for-shared-data.md) records this decision.

## Storage ownership

| Store | Data |
|---|---|
| `database.sqlite` | Workspace registration, settings and lifecycle; task data with the workflow and version of each task; agent session turns; custom workflows, their drafts and published versions; workflow roles; the workflows that each workspace enables; custom roles; prompt overrides and appends; runtime profiles and runtime policies; Git defaults; Autopilot policy; host identity; remote-access settings. |
| `config.json` | Theme, appearance, chat, Kanban, general UI, notifications, reusable prompts, model favorites, preferred Open In tool, active workspace, order, recent workspaces, and Agent Studio state. |
| `usage-index.sqlite` | A disposable cache of the native runtime history and the last downloaded API rates for the Usage page. Deleting it costs one rebuild. See [Usage](usage.md#index). |
| Existing external files | Asset bytes and owner markers, worktrees, browser permissions and saved tabs, MCP discovery, logs, Electron profiles, and keychain secrets. |

The settings adapter composes reads from both stores. Saves contain edited fields. Shared edits commit first; preference edits follow. A preference failure after a shared commit reports the saved shared fields and retains the failed preference edits.

Runtime permission policies use `agent_runtime_settings.policy_json`. Known runtimes, Antigravity included, store their `defaults` and `roleOverrides` objects. An Antigravity row stored before its policy existed has a NULL policy, and a read gives it the default policy. Other runtimes keep this column NULL. Reads and writes validate the payload and preserve omitted fields, empty collections, false values, rule order, and duplicates.

Workspace removal deletes only the target registration and owned rows. It keeps the database file and other workspaces.

### Agent session turns

- `agent_session_turns` stores one row for each user message that a runtime accepted, for every runtime. The runtime kind, the native session ID, and the user message ID are its key. A steer has its own row.
- The host writes the rows from the ordered live stream, not from adapters. A row keeps the user message time, a fingerprint of its text, and the model. The row of the last message of a run also keeps the end time, the duration since the first message of the run, the outcome, the final reply ID, and the stop notice of a run that the user stopped.
- A history read adds the saved facts where the runtime history has only approximate times. A row applies only when the history has its user message ID with the same text fingerprint.
- Each row keeps the runtime and the model of its turn, so turns of several runtime sessions can form one conversation.
- Workspace removal deletes the rows of the workspace. Task and Workspace Session deletion keep them, because the native session stays in the runtime.

### Workflow library

- `workflows` stores one row for each custom workflow. The built-in workflow has no row. A delete while only closed tasks use the workflow sets `deleted_at_ms` and keeps the row and its versions, so those tasks still open. The library does not list the workflow, and its ID stays taken.
- `workflow_drafts` stores the one draft of a workflow as a `workflowDocumentSchema` value. A rename of a workflow without a version updates its draft through `ON UPDATE CASCADE`.
- `workflow_versions` stores each published version as a `workflowVersionDocumentSchema` value. A version never changes.
- `workflow_roles` stores each workflow role as an `agentRoleDefinitionSchema` value. `updated_at_ms` tells a host that its compiled copy of the role is older.
- `workflow_availability` stores the rule of a workflow that not every workspace can use: `only` the listed workspaces, or every workspace `except` them. `workflow_availability_workspaces` lists those workspaces. A workflow without a rule is available to every workspace, also to a workspace added later. The built-in workflow can have a rule too.
- `host_settings.default_workflow_id` names the workflow of a new task. The library service keeps it available to every workspace and blocks its delete.
- `tasks.workflow_id` and `tasks.workflow_version` name the workflow version of a task. A NULL version means the built-in workflow that ships with the app. No foreign key goes from `tasks` to `workflow_versions`, so the library service checks the references before a delete.
- A workflow delete and a role delete remove the settings keyed by the workflow or the role in the same transaction.
- Each host caches compiled versions by workflow ID and version. A task read loads a version that the cache lacks in the same database session. The latest versions, the availability, the default, and the roles come from database reads.

### Runtime profiles

- `runtime_profiles` stores one row for each runtime profile, including the default profile of each runtime kind (whose ID equals the runtime kind) and user-created named profiles. Each row stores `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, and `environment_json`.
- `environment_json` stores ordinary variable values and secret variable names with `secret: true`, never secret values. The OS secure store keeps the secret values under the service name `OpenDucktor Runtime Profiles`, keyed by a hash of the resolved configuration directory and the profile ID, with no plain-file fallback.
- `task_sessions`, `workspace_sessions`, workspace model defaults, role defaults, and session handoff links store `runtime_profile_id`. Existing rows backfill to their `runtime_kind` default profile ID on migration.
- Permission policies in `agent_runtime_settings.policy_json` remain per runtime kind and apply to every profile of that kind.

### GitLab accounts

- `gitlab_accounts` stores one row for each GitLab user on each instance. The OS secure store keeps the secret of each account under the service name `OpenDucktor GitLab`, keyed by the account ID.
- `workspace_gitlab_config` stores the instance URL, project path, linked account, project remote, and HTTP consent of a GitLab repository. Its account key uses `ON DELETE RESTRICT`, so an account cannot go while a workspace links it.
- The host deletes an account and its secret when no workspace links it: after a settings save that unlinks it, after workspace removal, and in the background at host start.

## Settings queries

Use the settings port's narrow global, Autopilot, workspace, repository-path, or catalog read for each caller. Reserve the full snapshot for callers that need all settings. Workspace projections use indexed child queries and preserve collection order without joining independent lists together.

Startup completes the import before the settings adapter exists, so settings reads do not check the import marker. A missing host settings row stops the read with one error that tells the user to restart the host.

| Read | SELECT statements |
|---|---:|
| Full settings | 3 |
| Global settings | 2 |
| Autopilot settings | 1 |
| One workspace, by ID or path | 1 |
| Workspace catalog, with its revision | 1 |

Settings writes compare each group with its current value and replace only changed groups. A runtime policy edit replaces one runtime row. Relational collection inserts use batches of 100 rows to stay within the supported SQLite bind limit. Query-budget tests cover these paths in the SQLite adapter.

## Upgrade and recovery

1. Stop all older hosts that use the config root. Every host that shares it must use a compatible upgraded version.
2. Start an upgraded host. It reads supported config versions 2 through 4 before it takes the database write lock. Tool discovery for a version 2 file runs at this step.
3. The import runs on a worker thread, so the host thread stays free. Electron shows an upgrade window until the import ends. The worker makes consistent snapshots of registered task stores in `<config-root>/.host-database-import`, normalizes the copies with the legacy migrations, and imports all sources and the completion marker in one transaction. It removes the snapshot folder when it ends, and again at the start of a later import.
4. After the database import commits, preserve the original settings file as `config.json.backup`. Atomically replace `config.json` with preferences-only version 5 before the host becomes ready. Preserve the first backup. A new config root writes default preferences without a backup.
5. If the database import fails, Electron shows the error, the named source, and the log location. Correct the named source or restore a compatible backup and restart. Original sources remain intact. If the file step fails after the database commit, startup stops with the file error. A restart finishes that step without importing data again.
6. Later starts use the root database and never import retained copies over current data. Original task-store databases remain in place. The JSON version and existing database completion marker control recovery; no second marker is stored.

A missing legacy workspace database represents an empty store. Unregistered directories remain untouched. An unreadable, corrupt, invalid, or unsupported existing source stops the import.

Migration preserves the data and migration history from `main`. Earlier schemas from this development branch are not supported upgrade sources.

Task-session start times retain their exact instant as integer milliseconds. Their public form becomes canonical UTC ISO 8601. A date that cannot convert without loss stops the import and identifies the record to correct.

Pull request and direct merge dates are also integer milliseconds. Their public form is canonical UTC ISO 8601. Providers can send precision below one millisecond, and the host drops it. A date that is not a zoned ISO 8601 date stops the import or the write and names the field.

## Backup and downgrade

For a compatible backup, stop all hosts and copy `database.sqlite` and `config.json`. Back up external asset files separately.

An older binary cannot use the host database and rejects preferences version 5. To run an older version, stop all hosts and restore `config.json.backup` as `config.json`. The original task-store databases are still in `task-stores`. Changes made after the upgrade are only in `database.sqlite`, so the older version does not show them.

When you upgrade again, the host database is already complete, so the host does not import changes that the older version made. If `config.json` is an older version again and differs from `config.json.backup`, startup stops and names both files. Keep the settings you need, move one file aside, then restart.

## Concurrent database access

Hosts acquire write ownership before reading values used by a mutation. Independent field edits merge against current rows. For valid edits to the same field, the last committed save wins. A stale save cannot recreate a removed target.

Processes use the same database without synchronization. Explicit reads return current committed rows. Another process's changes do not automatically refresh an open view. Use an explicit reload or later read to obtain them. Local commands keep the existing task and workspace-session events.

Autopilot starts only from qualifying local committed transitions. Startup, migration, and reads do not dispatch work. Queued work retains the existing host-local cancellation rules.

Runtime sessions and worktree activity are local to each host. When one host closes or removes a workspace, it checks only its own sessions. A session in another host can lose its worktree. Later database writes from that host fail with an actionable error. Close a workspace in every host before you remove it.

## Change the schema

1. Edit the typed schema modules, then run `bun run db:generate` in `packages/host`. It writes the next `drizzle-host` migration.
2. Never edit or regenerate a migration that a release contains. The host rejects a database whose applied migration history differs from its own files.
3. Write CHECK constraints with the `column` helper from `sqlite-schema-sql.ts`. A CHECK that names its table fails when SQLite rebuilds that table.
4. Use CHECK constraints for structural rules, such as Boolean values, ranges, and row variants. Validate open value lists, such as runtime kinds and icons, in `packages/contracts`. A new value then needs no table rebuild.
5. Review each `__new_` table rebuild in a generated migration. The host applies migrations with foreign keys off, as the SQLite schema change procedure requires, and then runs `PRAGMA foreign_key_check`. With foreign keys on, a rebuild deletes child rows through `ON DELETE CASCADE`.
6. Put large text and BLOB columns last in a table. SQLite reads a column after a large value through its overflow pages.

## Source owners

Typed schema modules are in `packages/host/src/adapters/sqlite`. Root migrations are in `drizzle-host`; `drizzle` remains only for legacy source normalization. `sqlite-host-database-import.ts` owns atomic import, and `host-database-import-worker.ts` runs it on a worker thread. `sqlite-task-repository-context.ts` owns the shared connection and applies the workspace access policy from `domain/workspace-access.ts`.
