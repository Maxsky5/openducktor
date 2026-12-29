import { normalizePathForComparison } from "../../domain/path-comparison";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";

const operation = "sqliteHost.upgradeRunners";
const upgradeError = (reason: string) =>
  new HostOperationError({
    operation,
    message: `${reason} Restore the matching database.sqlite and runner.sqlite backup before upgrading.`,
  });

/** Both 0020 and legacy import run this with the original runner store attached. */
export const moveLocalCheckoutSettings = (transaction: HostDatabaseSession) =>
  Effect.gen(function* () {
    const run = (query: ReturnType<typeof sql>) =>
      transaction.execute((db) => db.run(query), operation);
    const [upgraded] = yield* transaction.execute(
      (db) => db.values(sql`SELECT 1 FROM runner.runner_workspace_overrides LIMIT 1`),
      operation,
    );
    if (upgraded)
      return yield* upgradeError(
        "runner.sqlite already has the repository settings of a later upgrade.",
      );
    const localAction = sql`NOT EXISTS (
      SELECT 1 FROM workspace_shared_setting_overrides o
      WHERE o.workspace_id = a.workspace_id AND o.setting_key = json_array('actions', a.action_id)
    )`;
    const localHooks = sql`NOT EXISTS (
      SELECT 1 FROM workspace_shared_setting_overrides o
      WHERE o.workspace_id = w.workspace_id AND o.setting_key = json_array('beforeWorktreeRemoval')
    )`;
    const localPaths = sql`NOT EXISTS (
      SELECT 1 FROM workspace_shared_setting_overrides o
      WHERE o.workspace_id = w.workspace_id AND o.setting_key = json_array('worktreeCopyPaths')
    )`;
    yield* run(sql`INSERT INTO runner.runner_workspace_overrides
      (workspace_id, local_actions_json, local_default_action_id, local_before_removal_json, local_copy_paths_json)
      SELECT w.workspace_id, (
        SELECT json_group_array(json_object(
          'position', a.position, 'action', json_object(
            'id', a.action_id, 'icon', a.icon, 'name', a.name, 'command', a.command,
            'runOnWorktreeCreate', json(CASE a.run_on_worktree_create WHEN 1 THEN 'true' ELSE 'false' END),
            'waitBeforeAgentStart', json(CASE a.wait_before_agent_start WHEN 1 THEN 'true' ELSE 'false' END)
          )))
        FROM (SELECT * FROM workspace_actions WHERE workspace_id=w.workspace_id ORDER BY position) a
        WHERE ${localAction}
      ), w.default_action_id,
      CASE WHEN ${localHooks} THEN (SELECT json_group_array(command) FROM (
        SELECT command FROM workspace_before_worktree_removal_commands WHERE workspace_id=w.workspace_id ORDER BY position
      )) END,
      CASE WHEN ${localPaths} THEN (SELECT json_group_array(path) FROM (
        SELECT path FROM workspace_copy_paths WHERE workspace_id=w.workspace_id ORDER BY position
      )) END
      FROM workspaces w JOIN runner.checkouts c ON c.workspace_id=w.workspace_id`);
    yield* run(
      sql`DELETE FROM workspace_actions AS a WHERE ${localAction} AND workspace_id IN (SELECT workspace_id FROM runner.checkouts)`,
    );
    yield* run(
      sql`UPDATE workspaces SET default_action_id=NULL WHERE workspace_id IN (SELECT workspace_id FROM runner.checkouts)`,
    );
    yield* run(
      sql`DELETE FROM workspace_before_worktree_removal_commands AS w WHERE ${localHooks} AND workspace_id IN (SELECT workspace_id FROM runner.checkouts)`,
    );
    yield* run(
      sql`DELETE FROM workspace_copy_paths AS w WHERE ${localPaths} AND workspace_id IN (SELECT workspace_id FROM runner.checkouts)`,
    );
  });

export const verifyLocalRunner = (transaction: HostDatabaseSession, fresh = false) =>
  Effect.gen(function* () {
    const [bound] = yield* transaction.execute(
      (db) => db.values(sql`SELECT 1 FROM runner.runner_binding`),
      operation,
    );
    if (bound)
      return yield* upgradeError(
        "This config directory belongs to a standalone runner. Choose a server directory.",
      );
    if (fresh) {
      const [saved] = yield* transaction.execute(
        (db) =>
          db.values(sql`SELECT 1 WHERE EXISTS(SELECT 1 FROM runner.checkouts)
        OR EXISTS(SELECT 1 FROM runner.runtime_profiles) OR EXISTS(SELECT 1 FROM runner.runner_journal_state WHERE last_cursor>0)`),
        operation,
      );
      if (saved)
        return yield* upgradeError(
          "A runner store with existing data has no corresponding host database.",
        );
    }
  });

type QueueOwner = {
  workspaceId: string;
  runtimeKind: string;
  sessionId: string;
  directory: string;
  ownerDirectory?: string;
};

const verifyQueueOwners = (transaction: HostDatabaseSession) =>
  Effect.gen(function* () {
    const rows = yield* transaction.execute(
      (db) =>
        db.values<[string, string, string, string, string | null]>(
          sql`SELECT q.workspace_id, q.runtime_kind, q.external_session_id, q.working_directory,
          coalesce(t.working_directory, s.working_directory)
        FROM session_message_queues q
        LEFT JOIN task_sessions t ON q.owner_kind='workflow' AND q.workspace_id=t.workspace_id
          AND q.task_id=t.task_id AND q.task_role=t.role AND q.runtime_kind=t.runtime_kind
          AND q.external_session_id=t.external_session_id
          AND t.runner_id=(SELECT runner_id FROM runner.runner_identity)
        LEFT JOIN workspace_sessions s ON q.owner_kind='repository' AND q.workspace_id=s.workspace_id
          AND q.workspace_session_id=s.id AND q.runtime_kind=s.runtime_kind AND q.external_session_id=s.external_session_id
          AND s.runner_id=(SELECT runner_id FROM runner.runner_identity)`,
        ),
      operation,
    );
    const queues = new Map<string, QueueOwner>();
    for (const [workspaceId, runtimeKind, sessionId, directory, candidate] of rows) {
      const path = normalizePathForComparison(directory);
      const key = JSON.stringify([workspaceId, runtimeKind, sessionId, path]);
      const queue: QueueOwner = queues.get(key) ?? {
        workspaceId,
        runtimeKind,
        sessionId,
        directory,
      };
      if (queue.directory !== directory)
        return yield* upgradeError(
          `Duplicate paths for queue ${sessionId} in workspace ${workspaceId}.`,
        );
      if (candidate !== null && normalizePathForComparison(candidate) === path) {
        if (queue.ownerDirectory !== undefined)
          return yield* upgradeError(
            `Ambiguous owner of queue ${sessionId} in workspace ${workspaceId}.`,
          );
        queue.ownerDirectory = candidate;
      }
      queues.set(key, queue);
    }
    for (const {
      workspaceId,
      runtimeKind,
      sessionId,
      directory,
      ownerDirectory,
    } of queues.values()) {
      if (ownerDirectory === undefined)
        return yield* upgradeError(
          `Cannot verify the owner of queue ${sessionId} in workspace ${workspaceId}.`,
        );
      if (directory === ownerDirectory) continue;
      // Queue edits use exact SQLite keys. Give both tables the session's spelling in this transaction.
      const key = sql`workspace_id=${workspaceId} AND runtime_kind=${runtimeKind}
        AND external_session_id=${sessionId} AND working_directory=${directory}`;
      yield* transaction.execute(
        (db) =>
          db.run(
            sql`UPDATE session_message_queues SET working_directory=${ownerDirectory} WHERE ${key}`,
          ),
        operation,
      );
      yield* transaction.execute(
        (db) =>
          db.run(
            sql`UPDATE session_message_queue_entries SET working_directory=${ownerDirectory} WHERE ${key}`,
          ),
        operation,
      );
    }
  });

export const prepareRemoteRunnerUpgrade = (
  transaction: HostDatabaseSession,
  freshHeadless: boolean,
) =>
  Effect.gen(function* () {
    yield* verifyLocalRunner(transaction);
    const identities = yield* transaction.execute(
      (db) =>
        db.values<[string, string]>(
          sql`SELECT r.runner_id, i.runner_id FROM runners r CROSS JOIN runner.runner_identity i`,
        ),
      operation,
    );
    if (identities.length !== 1 || identities[0]?.[0] !== identities[0]?.[1])
      return yield* upgradeError(
        `The original runner ID does not match the registration (${identities.map((row) => row[0]).join(", ")}).`,
      );
    if (freshHeadless) {
      yield* transaction.execute((db) => db.run(sql`DELETE FROM runners`), operation);
      // A fresh 0010 seeded disabled defaults. Discover them on the first embedded start.
      yield* transaction.execute(
        (db) => db.run(sql`DELETE FROM runner.runtime_profiles`),
        operation,
      );
      return;
    }
    yield* verifyQueueOwners(transaction);
    yield* moveLocalCheckoutSettings(transaction);
  });
