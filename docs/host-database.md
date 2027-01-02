# Host database

OpenDucktor stores shared workspace data and settings in `<config-root>/database.sqlite`, the server database. [ADR 0013](adr/0013-use-one-host-database-for-shared-data.md) records this decision. The machine-local data of the embedded runner is in `<config-root>/runner.sqlite`, the runner store. [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md) records the split.

## Storage ownership

| Store | Data |
|---|---|
| `database.sqlite` | Workspaces and runner bindings, runner registrations and proof hashes, replay cursors, tasks, session records, handoffs, turns, subagents, snoozes, Routines and their runs, queues, workflows, roles, prompts, model choices, global default models, policies, Git defaults, workspace environment, host identity and remote access settings. |
| `runner.sqlite` | Runner identity and server binding, checkouts, trust, worktree settings, branch claims, runner overrides, runtime profiles, journal counter and pending facts. |
| `config.json` | Theme, appearance, chat, Kanban, general UI, notifications with `notifications.snoozeEnded`, `notifications.runnerResourcesLow`, and `notifications.routineProblem`, reusable prompts, preferred Open In tool, active workspace, order, recent workspaces, and Agent Studio state. |
| `usage-index.sqlite` | A disposable cache of the native runtime history and the last downloaded API rates for the Usage page. Deleting it costs one rebuild. See [Usage](usage.md#index). |
| Existing external files | Asset bytes and owner markers, worktrees, browser permissions and saved tabs, MCP discovery, logs, Electron profiles, and keychain secrets. |
| Files of a registered checkout | The shared settings in `.openducktor.json` and the shared workflows in `.openducktor/workflows`. The team edits them through Git. See [Shared repository files](#shared-repository-files). |

The settings adapter composes reads from both stores. Saves contain edited fields. Shared edits commit first; preference edits follow. A preference failure after a shared commit reports the saved shared fields and retains the failed preference edits.

Runtime permission policies use `agent_runtime_settings.policy_json`. Known runtimes, Antigravity included, store their `defaults` and `roleOverrides` objects. An Antigravity row stored before its policy existed has a NULL policy, and a read gives it the default policy. Other runtimes keep this column NULL. Reads and writes validate the payload and preserve omitted fields, empty collections, false values, rule order, and duplicates.

Workspace removal deletes only the target registration and owned rows. It keeps the database file and other workspaces.

### Runner transfers

The server records one undecided move per workspace and task or root chat in `runner_transfers`. The ownership transaction sets the decision, runner, session paths, profiles, models, links and queue keys together. A move without a decision after a server restart leaves the source in control. The server keeps outstanding cleanup acknowledgements and the last failure. It does not store the Git pack or the native export.

The runner keeps a `transfer_cleanup_plans` row in `runner.sqlite` until it settles the move. An intent records a planned change. Only a verified item can enter removal. The plan includes the prior branch tip and claim so that a failed move can restore them. Cleanup clears an unconfirmed branch change only if the ref matches its previous state. It clears an unconfirmed worktree creation only if the folder and Git registration are both absent.

The column `workspace_sessions.worktree_origin` distinguishes a worktree that OpenDucktor created for this chat from one that it reused. A null value gives no permission to delete the worktree. A move keeps shared worktrees and the main checkout.

### Runner registration and replay

`runners` keeps each stable runner ID, kind, display name, platform, app version and revocation state. `workspace_runners` has one row per workspace and runner pair. The server stores no live connection state in these rows. The runner reports its checkout only while connected. The [runner protocol](remote-host-protocol.md#runner-protocol) uses the same ownership checks for embedded and remote execution.

`runner_registration_tokens` stores a token ID, SHA-256 hash, optional recovery target and issue and expiry times. `runner_credentials` stores the current credential hash and issue time for each remote runner. Revocation removes the hash. Only [the action to forget a revoked runner](remote-host-protocol.md#forget-a-revoked-runner) deletes a `runners` row. It deletes or clears each reference first in the same transaction, and the foreign keys refuse a reference that remains. The runner keeps its stable `runner_identity`, its `runner_binding` with the server ID, URL and HTTP consent, and a separate protected credential.

`runner_journal_state.last_cursor` and `runner_session_facts` in each runner store share a transaction. The first cursor is 1. The counter continues after the server acknowledges and the runner deletes old facts. A fact can carry a submission ID, a message fingerprint, turn times and outcome or session activity. Only the first accepted input with visible naming text in a new root Workspace Session can supply bounded title text. The journal holds no transcript, inherited context or attachment bytes.

The server applies a fact and advances `runner_journal_cursors.applied_cursor` for that runner in one transaction. This includes any turn, session, side chat and queue writes. Publication and acknowledgement follow commit. Duplicate facts do not repeat effects. An embedded host skips the facts that another host on the same root committed and removed. A new registration starts at the last cursor that its runner reports, so a forgotten machine does not replay facts of removed sessions. An unresolved gap or a failed write preserves the unacknowledged facts. Do not reset counters or discard a journal to force a reconnect.

### Credentials

Use the OS secure store. On Linux without a keychain, see [headless key setup](web-runner.md#protect-secrets-on-headless-linux). The opt-in store uses AES-256-GCM and a private 32-byte key outside the config directory. Each `credentials/headless/<id>.json` has `version: 1` and base64url fields `nonce`, `ciphertext` and `tag`. Each write uses a new 12-byte nonce and a 16-byte tag. The service and account identify the authenticated data and the SHA-256 file ID. Directory mode is `0700` and file mode is `0600`.

An existing OS marker or encrypted record selects its store. Conflicting markers, a wrong key or a damaged record stop the operation. Restore the original key, records and permissions. Do not delete the marker or change stores to bypass a read failure.

### Model settings

- `model_choices` stores the on/off choice and the favorite of a model. `runtime_kind`, `provider_id` and `model_id` name the model, for every profile of the runtime. `enabled` or `favorite` is NULL when the row does not set it.
- `global_model_defaults` stores the default, naming and role models. `slot` is `default`, `naming` or `role`, and `role_id` is empty for the first two.
- `runner_id` gives the level of a row in both tables. NULL means all runners. A value means an exception of that runner. Two partial unique indexes keep one row for each key in each level.
- A shared default always uses the built-in profile of its runtime. A default of a runner can name a profile of that runner.
- `resolveModelSlot` in `packages/core/src/services/model-settings.ts` reads levels from specific to general: repository, runner, then all runners. In each level, the role model wins over the default model. A model with no choice is on and is not a favorite.
- A write that sets an exception back to the shared value deletes the exception. A write of a shared value keeps all exceptions.
- The same transaction that forgets a runner deletes its rows.
- A later level, such as a user, needs one more optional column and one more partial index per table. The existing rows keep their meaning.
- Migration `0023_model_settings.sql` adds the tables. Its data step reads the models that the embedded runner turns off in every profile that is not removed, and the migration saves them as shared choices. If two profiles disagree about a model, the model stays on. Lists of other runners are not imported.
- After the migration, startup merges the favorites of `config.json` into the shared choices, then rewrites the file without `agentModelFavorites`. A restart after a failure between these steps imports the same favorites again and changes nothing.

### Agent session turns

- `agent_session_turns` stores one row for each user message that a runtime accepted, for every runtime. The runner ID, runtime kind, native session ID and user message ID form its key. A steer has its own row.
- The runner detects each turn in the ordered live stream of its sessions, not in adapters, and journals it as a session fact. The server writes the rows from these runner journal facts, as [the session fact journal](agent-orchestrator-module-map.md#session-fact-journal) tells. A row keeps the user message time, a fingerprint of its text, and the model. The row of the last message of a run also keeps the end time, the duration since the first message of the run, the outcome, the final reply ID, and the stop notice of a run that the user stopped.
- Each fact write is idempotent or monotonic: a turn start keeps the first row, and a turn end writes the same values again. Two processes that observe the same native session thus write the same rows.
- A history read adds the saved facts where the runtime history has only approximate times. A row applies only when the history has its user message ID with the same text fingerprint.
- Each row keeps the runtime and the model of its turn, so turns of several runtime sessions can form one conversation.
- Workspace removal deletes the rows of the workspace. The removal of a runner deletes the rows of that runner. Task and Workspace Session deletion keep them, because the native session stays in the runtime.

### Per-session MCP overrides

- `task_sessions.mcp_server_overrides` and `workspace_sessions.mcp_server_overrides` store optional per-session MCP server toggles as a nullable JSON text map from server name to boolean.
- Empty maps compact to `NULL` on write. Runtime handoff clears the stored column to `NULL`, because MCP overrides belong to the runtime that started the session.
- Migration `0013_session_mcp_overrides.sql` adds both nullable columns to existing databases.

### Session pull requests

- `workspace_sessions.pull_request` stores the pull request that the pull request sync linked to the session, as a nullable JSON text `pullRequestSchema` value.
- `workspace_sessions.pull_request_merge_action` stores the merge action of the session: `keep`, `archive`, or `archive_and_remove_worktree`. `NULL` follows the global setting.
- `host_settings.session_pull_request_merge_action` stores the global merge action. It defaults to `keep`.
- Migration `0019_session_pull_requests.sql` adds the three columns to existing databases.

### Automatic branch updates

- `workspaces.branch_auto_update` tells if each runner keeps the default target branch of the workspace current. It defaults to `0`.
- `workspaces.branch_auto_update_interval_minutes` stores the minutes between two updates. It defaults to `5`. The contract accepts 1 to 1440.
- Migration `0022_branch_auto_update.sql` adds both columns to existing databases.
- The database stores no result. The server keeps the last result of each checkout in memory. See [Automatic branch updates](git-comparison.md#automatic-branch-updates).

### Session message queues

The server saves the order, runner ID and pause state of each session queue. Each queued message keeps its own attachment copies in `<runner-root>/message-queue-attachments/<workspace ID>/<submission ID>`. The runner verifies these files during recovery. Cleanup checks the saved references under the same submission guard that protects file creation and queue commit.

A saved message waits for its session to reattach. A server disconnect does not prove that the agent stopped. Automatic dispatch needs a live session without blocking input. When the server did not see the last turn end, it also needs a replayed completion, or a completed saved turn that matches the last user message in the native history. Without this proof the queue is paused until the user resumes it. The write that claims a message succeeds only while the saved queue is unchanged, so one host sends the message. If the link fails before dispatch, the message stays queued until recovery. After dispatch, delivery can be uncertain. An interrupted or failed turn can leave the queue paused.

Startup marks saved in-flight entries as Delivery unknown. This can include a concurrent sender in another host. A matching receipt or replayed acceptance can settle the entry. Without proof, check the conversation before you dismiss or resend it. The server never retries an uncertain delivery automatically.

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

- The runner store table `runtime_profiles` stores one row for each runtime profile of the runner, including the default profile of each runtime kind (whose ID equals the runtime kind) and user-created named profiles. Each row stores `runtime_kind`, `name`, `enabled`, `executable_path`, `login_folder`, `arguments_json`, and `environment_json`.
- Runner migration `0001_disabled_models` adds `disabled_models_json`. Only a server without [model settings](#model-settings) uses this list and edits it. A newer server keeps the choices for all its runners.
- `environment_json` stores ordinary variable values and secret variable names with `secret: true`, never secret values. The OS secure store keeps the secret values under the service name `OpenDucktor Runtime Profiles`, keyed by a hash of the resolved configuration directory and the profile ID, with no plain-file fallback.
- `task_sessions`, `workspace_sessions`, workspace model defaults, role defaults, and session handoff links store `runtime_profile_id`. Existing rows backfill to their `runtime_kind` default profile ID on migration. Each runner has its own profiles, so these columns have no foreign key to a profile. A launch with a removed, disabled, or unknown profile fails.
- The `enabled` state and executable of a runtime kind are the values of its default profile in the runner store. The server database keeps the runtime policy.
- The settings of the server hold only server values. A server view that shows a checkout or a runtime machine value reads it from the runner where it needs it, with one runner operation. A runner joins its own checkouts and runtime machine values with the server settings that it reads.
- A settings save writes the runtime profiles, the runtime machine values, and the checkouts of the runner in one runner store transaction.
- Permission policies in `agent_runtime_settings.policy_json` remain per runtime kind and apply to every profile of that kind.

### Side chats

Migration `0016_side_chats` links each child to a parent in the same workspace. The keys identify each conversation across runtime handoffs. Existing sessions stay independent.

The host saves the first accepted child message ID and the task chat title in the link. Workspace chats keep their existing title fields. For a context copy, the link stores the source boundary and digest until the first send. The accepted message replaces the boundary with a receipt for its hidden prefix. Native history stays in the runtime.

A child keeps its parent's runner. The client supplies a start ID so the server can check provisional starts after link loss. [First-message recovery](remote-host-protocol.md#session-facts-and-recovery) checks the saved context boundary and accepted child message before it removes the queue entry. The child keeps its own draft and attachments.

A parent archive or restore changes its children in the same transaction. A task role reset, task deletion or workspace removal clears the affected links with their owners.

### Session snoozes

Migration `0017_session_snoozes` adds the `session_snoozes` table. Each row snoozes one conversation of the session list until `wake_at_ms`. A NULL `wake_at_ms` snoozes it until the session needs the user.

- The primary key is `workspace_id` and `chat_key`. `chat_key` is the `handoffChatKey` of the conversation. A read decodes the conversation from it, as `side_chats` does. A task conversation keeps its first handoff member in the key, so a runtime handoff keeps the snooze.
- Exactly one owner column is set: `workspace_session_id` for a chat, or `task_id` for a task conversation. A chat delete, a task delete, or a workspace removal deletes the row through `ON DELETE CASCADE`. The removal of a runner also deletes the rows of its task conversations.
- A new snooze of a conversation replaces its row.
- Before the host serves commands, it deletes each row whose wake time passed. It sends no event and no notification for them.
- The host deletes a row at its wake time, when the session needs the user, and when the conversation leaves the session list. It does not change the task, the saved session records, or the runtime.

`notifications.snoozeEnded` in `config.json` holds the **Snooze ended** setting. It is not a key of `notifications.kinds`, because an older client rejects an unknown key there. When the field is missing, a read adds the default: enabled, with in-app and OS delivery and the global sound.

`notifications.runnerResourcesLow` holds the **Runner low on memory or disk** setting in the same way. Its default is enabled, with in-app delivery and the global sound. An older version of OpenDucktor refuses a `config.json` with this field, so restore the `config.json` of that version before you run it.

### Routines

Migration `0024_routines` adds the `routines` and `routine_runs` tables. [Routines](architecture-overview.md#routines) describes the rules that use them.

- `routines` holds the settings and the state of each Routine. `schedule` and `model` are JSON columns with the contract schemas `routineScheduleSchema` and `agentSessionModelSelectionSchema`. A workspace removal deletes the rows through `ON DELETE CASCADE`.
- `next_run_at_ms` is the earliest due time without a result. It stays in the past while a run waits. A check constraint allows it only for an active Routine.
- `runner_id` is NULL after the user forgot the runner. The same transaction pauses the active Routines of that runner and settles a waiting run as Skipped.
- `routine_runs` holds one row for each due time and for each manual run. The unique key of `routine_id` and `due_at_ms` prevents a second result for a due time. `due_at_ms` is NULL only for a manual run.
- The claim of a run reserves `session_id` before the session exists, so this column has no foreign key. `custom_agent_role_id` has none either, because a deleted role must give a Failed run with its reason.
- Each new run deletes the rows after the newest 100. It keeps an older row while its session is not archived, because the overlap rule and the cleanup still need it. It also keeps the last Started row, and the first Missed or Failed row with each reason since then, because they stop a repeated notification. The history shows at most 100 rows.
- `cleaned_up_at_ms` marks a session that the cleanup archived. The cleanup does not archive it again after the user restores it.

`notifications.routineProblem` in `config.json` holds the **Routine missed or failed** setting. It has its own field for the same reason as `notifications.snoozeEnded`.

### OpenDucktor subagents

Server migration `0018_subagents` adds two nullable fields. Existing rows keep their behavior.

- `side_chats.delegation` holds the first run ID, the parent's request ID, a fingerprint of the title, prompt and requested model, and the permission binding. A unique index scopes request IDs to the logical parent in its workspace. A delegated link cannot have a context copy.
- `agent_session_turns.delegation` links the turn to its run and any results it received. The last turn can record the terminal outcome. One parent turn can receive several results.
- The host stores no separate prompt, result text, error, pending input, or credential in these fields. The runtime keeps the transcript. The normal message queue can keep unsent follow-ups.
- On restart the server reads the links, turn facts across handoffs, and matching runtime messages. A read does not restart a launch or repeat a delivery. Recovered follow-ups wait for the user to resume the queue.
- The agents of a remote runner continue while the server is down. When the runner connects to the new server, the server [continues their open runs](remote-host-protocol.md#continue-subagent-runs-after-a-server-restart). The agents of the embedded runner stop with the host, so their open runs stay unconfirmed.
- When a launch fails before a child session exists, the parent can still show the failure. Use the completed tool reply or match the launch receipt to the verified result message in the parent's history. Do not create a child link during recovery.
- Archive, restore, reset, and removal follow the parent links through all levels.

### Shared repository files

A team can keep repository settings and custom workflows in the registered checkout. This is a narrow exception to [ADR 0013](adr/0013-use-one-host-database-for-shared-data.md): the files supply only the values that a team shares. The server keeps registration, task data and explicit server overrides. Each runner keeps its checkout, local overrides and trust.

- The runner store column `checkouts.trusted_repo_path` holds the checkout path that the user trusted. Trust applies only while it equals `repo_path`, so a repoint ends it. A settings save never changes it.
- `checkouts.trusted_commands_digest` covers actions, removal commands and shared environment values. When the digest changes, review the commands and environment again. Other trusted settings remain available.
- On first open, review the checkout files or continue without trust. A grant checks the path, file revision and command digest. A decline or revocation sets `checkouts.trust_declined` and clears the grant. Granting trust or changing the folder clears the decline. A new folder requires a new decision.
- The repository config that clients read omits the private trust columns. Only the runner reads and writes them. The server uses the `checkouts.readTrust` and `checkouts.updateTrust` runner operations, and the runner applies a trust change in its own transaction. A workspace settings save does not write them.
- `runner_workspace_overrides` stores explicit runner edits for actions, removal commands, copy paths and environment variables. `workspace_shared_setting_overrides` marks explicit server values. `workspace_environment` stores server environment entries. Resolve each action ID and variable name separately. Treat each list of removal commands or copy paths as one value.
- An explicit runner value wins, then an explicit server value, then the trusted shared file. Upgraded checkouts keep their original local values below the file. Otherwise OpenDucktor uses its defaults. Clearing an override restores inheritance. An empty list or string is an explicit value. The runner settings can delete the original local values, change the order of the original actions, and save them in the shared file. No edit adds an original local value.
- Keep shared action order and append other effective actions. `effectiveDefaultActionId` uses the configured default when present in that list. Otherwise it uses the first effective action. The configured default belongs to the workspace and can name an action that only one runner has. The original default applies while the workspace has none.
- `repository_workflow_versions` stores each version of a workflow file that a context read or a task create admitted. `workflow_id` is the host ID `repository:<workspaceId>:<authored ID>`, and the bundled roles have host IDs of the same form. A version never changes. A new version needs content that differs from the latest version. `tasks.workflow_id` and `tasks.workflow_version` name the version of a task, as for host workflows.
- The runner store table `task_branch_claims` stores the exact branches that the worktree setup of each task created. See [Related local branches](task-workflow-actions.md#related-local-branches).
- Local settings of a repository workflow, such as the model default of a bundled role, use the existing workspace rows with the host IDs.

Each operation reads the settings of its workspace once with `readRepoSettings`, which reads the current settings file of a trusted checkout. The operation then calls `requireShared` with the settings that it needs, before its first change. The result types only those shared fields, so a read of another shared field does not compile. Add the needs of a new operation to `packages/host/src/application/workspaces/shared-setting-needs.ts`. An invalid or unreadable trusted file stops the operations that need a setting without a local override. A local override covers one scalar setting or one entry of a keyed setting, so an operation that needs a whole keyed setting stops until the user fixes the file or revokes trust. `workspace_get_repo_config` does not fail for a broken file: it returns the effective settings, and `blockedSharedSettings` names the settings that keep their local values. Workspace removal deletes these rows through `ON DELETE CASCADE`.

### GitLab accounts

- `gitlab_accounts` stores one row for each GitLab user on each instance. The OS secure store keeps the secret of each account under the service name `OpenDucktor GitLab`, keyed by the account ID.
- `workspace_gitlab_config` stores the instance URL, project path, linked account, project remote, and HTTP consent of a GitLab repository. Its account key uses `ON DELETE RESTRICT`, so an account cannot go while a workspace links it.
- The host deletes an account and its secret when no workspace links it: after a settings save that unlinks it, after workspace removal, and in the background at host start. This includes an account that was connected for a repository search but never linked.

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

A missing legacy workspace database represents an empty store. Unregistered directories remain untouched.

The import gives the embedded runner to each task that has a session or a folder at `<effective worktree base>/<taskId>`, as migration `0015_runner_split` does. The import reads the worktree bases before its write transaction. An unreadable, corrupt, invalid, or unsupported existing source stops the import.

Migration `0002_runner_recovery` updates the runner store. Migration `0020_remote_runners` checks the original embedded ID and queue owners with the runner store attached. The upgrade compares working directories with the session path rules. It ignores case for Windows drive paths and keeps case for POSIX paths. It writes the session path to the queue and its entries when equivalent paths have different spellings.

A missing or ambiguous owner, duplicate queue identity or runner ID mismatch stops the upgrade. Check the record in the error message. Restore both databases from the same backup before you retry.

The upgrade names the original ID `Embedded runner`. The next start replaces this name with the name of the computer. A name that the user gave stays. The upgrade imports checkout bindings and assigns prior turns and queues to that ID. It preserves the assignments of tasks and sessions and leaves unassigned tasks free to choose. `tasks.pending_runner_id` holds a first launch reservation. Turn, queue and handoff keys now include the runner. The `0016_side_chats` links, boundaries, digests, receipts and titles stay intact.

Unmarked machine actions, their order, the default action, removal commands and copy paths stay with the original checkout. Marked overrides remain on the server. Existing grants remain valid. A fresh headless server starts with zero registrations.

Migration preserves the data and migration history from `main`. The host also recognizes preview migrations at earlier positions. Runtime handoffs moved from `0005` to `0008`. Subagents moved from `0017` to `0018`. Remote runners moved from `0017` or `0019` to `0020` and runner recovery from `0001` to `0002`. The stores check the original date, SQL hash and preceding history before they apply the intervening migrations and update the migration history. They do not run the same SQL twice.

Task-session start times retain their exact instant as integer milliseconds. Their public form becomes canonical UTC ISO 8601. A date that cannot convert without loss stops the import and identifies the record to correct.

Pull request and direct merge dates are also integer milliseconds. Their public form is canonical UTC ISO 8601. Providers can send precision below one millisecond, and the host drops it. A date that is not a zoned ISO 8601 date stops the import or the write and names the field.

## Backup and downgrade

The host makes no automatic copy of the databases before migration. Stop all servers and runners before an upgrade, backup or restore. Keep a matched set from the same stopped state.

- Copy `database.sqlite`, `config.json`, the server approval files and each `runner.sqlite`, including the embedded one.
- Back up task assets, checkout and worktree contents, native runtime data, previews, staged files and each runner's `message-queue-attachments`.
- Preserve the matching OS credentials and credential files. Protect external key files separately. Do not copy secrets into ordinary settings.

To downgrade across `0020_remote_runners`, restore the complete pre-upgrade set. Mixing a newer cursor with an older runner or a newer runner with an older cursor can lose the evidence needed for replay. Changes made after the backup will be lost.

A binary from before the host database import cannot use it and rejects preferences version 5. To run an older version, stop all hosts and restore `config.json.backup` as `config.json`. The original task-store databases are still in `task-stores`. Changes made after the upgrade are only in `database.sqlite`, so the older version does not show them.

Migration `0015_runner_split` copies the machine-local data to `runner.sqlite` in the transaction of the migration, with the runner store attached. Both files use rollback journal mode, so they commit together or roll back together.

A version before migration `0015_runner_split` rejects a database that has this migration. To run such a version:

1. Stop all hosts that use the config root.
2. Restore the copy of `database.sqlite` that you made before the upgrade. The changes after the upgrade are lost.
3. Restore the copy of `runner.sqlite` from the same backup. If the backup has no `runner.sqlite`, delete `runner.sqlite`. A version before `0015_runner_split` does not open it.
4. Start the older version.

When you upgrade again, migration `0015_runner_split` runs again on the restored `database.sqlite`. Its data step replaces the checkouts, task branch claims, and runtime profiles in `runner.sqlite` with the values of `database.sqlite`. It keeps the runner ID. A new `runner.sqlite` gets a new runner ID. Migration `0020_remote_runners` then moves the repository settings to `runner.sqlite`. It stops when `runner.sqlite` already has the settings of a later upgrade, and it changes neither database. Do step 3, then start the upgrade again.

When you upgrade again, the host database is already complete, so the host does not import changes that the older version made. If `config.json` is an older version again and differs from `config.json.backup`, startup stops and names both files. Keep the settings you need, move one file aside, then restart.

## Concurrent database access

Hosts acquire write ownership before reading values used by a mutation. The runner store uses the same connection rules as the server database: no exclusive lock, rollback journal mode, and an immediate write lock for each write. Embedded instances that share a config root use the same runner ID and runner store. Independent field edits merge against current rows. For valid edits to the same field, the last committed save wins. A stale save cannot recreate a removed target.

Each server uses its own live registry. Owner-only local IPC announces committed registration, binding, placement, model settings, workspace removal and journal changes. Peers read the committed data, reject revoked credentials and publish their own state. If only one server has a remote link, the other servers report that runner offline. Each terminal revision belongs to a runner instance. Other local changes still need an explicit read where no event covers them.

Autopilot starts only from qualifying local committed transitions. Startup, migration, and reads do not dispatch work. Autopilot launch attempts retain their host-local cancellation rules. A host checks saved queue state before changing it, so a stale host cannot dispatch a message another host has already changed.

Close the workspace in each host before you remove it. Removal needs the runners with bound checkouts for worktree and file cleanup. An offline owner blocks removal until it reconnects. If its machine is lost, revoke the runner and forget it.

## Change the schema

1. Edit the typed schema modules, then run `bun run db:generate` in `packages/host`. It writes the next `drizzle-host` migration.
2. Never edit or regenerate a migration that a release contains. The host rejects a database whose applied migration history differs from its own files.
3. Write CHECK constraints with the `column` helper from `sqlite-schema-sql.ts`. A CHECK that names its table fails when SQLite rebuilds that table.
4. Use CHECK constraints for structural rules, such as Boolean values, ranges, and row variants. Validate open value lists, such as runtime kinds and icons, in `packages/contracts`. A new value then needs no table rebuild.
5. Review each `__new_` table rebuild in a generated migration. The host applies migrations with foreign keys off, as the SQLite schema change procedure requires, and then runs `PRAGMA foreign_key_check`. With foreign keys on, a rebuild deletes child rows through `ON DELETE CASCADE`.
6. Put large text and BLOB columns last in a table. SQLite reads a column after a large value through its overflow pages.

## Source owners

Typed schema modules are in `packages/host/src/adapters/sqlite`. Root migrations are in `drizzle-host`, and runner store migrations are in `drizzle-runner` (`bun run db:generate:runner`); `drizzle` remains only for legacy source normalization. `sqlite-host-database-import.ts` owns atomic import, and `host-database-import-worker.ts` runs it on a worker thread. `sqlite-task-repository-context.ts` owns the shared connection and applies the workspace access policy from `domain/workspace-access.ts`.
