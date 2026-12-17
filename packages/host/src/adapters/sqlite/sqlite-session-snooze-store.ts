import {
  agentChatRefSchema,
  TASK_CLOSED_STATE,
  type AgentChatRef,
  type SessionSnooze,
} from "@openducktor/contracts";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import type { SessionSnoozeStorePort } from "../../ports/session-snooze-store-port";
import {
  type HostDatabaseSession,
  sessionSnoozes,
  tasks,
  workspaceSessions,
} from "./sqlite-host-database-schema";
import type {
  SqliteHostDatabaseProvider,
  SqliteTaskRepositoryContextProvider,
} from "./sqlite-task-repository-context";
import { readTaskSessions } from "./sqlite-task-relations";
import { workspaceSessionScope } from "./sqlite-workspace-session-reads";

type SnoozeRow = typeof sessionSnoozes.$inferSelect;

const snoozeScope = (chat: AgentChatRef) =>
  and(
    eq(sessionSnoozes.workspaceId, chat.workspaceId),
    eq(sessionSnoozes.chatKey, handoffChatKey(chat)),
  );

/** Decodes the conversation of each row from its key, as the side chat links do. */
const decodeRows = (rows: readonly SnoozeRow[]) =>
  Effect.try({
    try: () =>
      rows.map((row): SessionSnooze => {
        const chat = agentChatRefSchema.parse(JSON.parse(row.chatKey));
        if (
          chat.workspaceId !== row.workspaceId ||
          (chat.kind === "workspace_session"
            ? chat.sessionId !== row.workspaceSessionId
            : chat.taskId !== row.taskId)
        )
          throw new Error("The session snooze does not match its saved owner.");
        return { chat, snoozedAt: row.snoozedAt, wakeAt: row.wakeAt };
      }),
    catch: (cause) =>
      new HostValidationError({
        message: "A saved session snooze is invalid. Check the host database.",
        cause,
      }),
  });

const notListed = () =>
  new HostValidationError({
    field: "chat",
    message: "Only a session in the session list can snooze. Reload the session list.",
  });

/** Requires the conversation in the session list: an active chat, or a saved session of an open task. */
const requireListed = (tx: HostDatabaseSession, chat: AgentChatRef) =>
  Effect.gen(function* () {
    const { workspaceId } = chat;
    if (chat.kind === "workspace_session") {
      const [row] = yield* tx.execute(
        (db) =>
          db
            .select({ archivedAt: workspaceSessions.archivedAt })
            .from(workspaceSessions)
            .where(workspaceSessionScope(workspaceId, chat.sessionId)),
        "sessionSnoozes.chat",
      );
      if (!row || row.archivedAt !== null) return yield* notListed();
      return { workspaceSessionId: chat.sessionId, taskId: null };
    }
    const [task] = yield* tx.execute(
      (db) =>
        db
          .select({ status: tasks.status })
          .from(tasks)
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, chat.taskId))),
      "sessionSnoozes.task",
    );
    if (!task || task.status === TASK_CLOSED_STATE) return yield* notListed();
    const records = yield* readTaskSessions(tx, workspaceId, chat.taskId);
    if (
      !records.some(
        (record) => record.role === chat.role && hasSameAgentSessionIdentity(record, chat.first),
      )
    )
      return yield* notListed();
    return { workspaceSessionId: null, taskId: chat.taskId };
  });

export const createSqliteSessionSnoozeStore = ({
  contextProvider,
  withHostDatabase,
}: {
  contextProvider: SqliteTaskRepositoryContextProvider;
  withHostDatabase: SqliteHostDatabaseProvider;
}): SessionSnoozeStorePort => ({
  set: ({ chat, snoozedAt, wakeAt }) =>
    contextProvider(chat, "sessionSnoozes.set", ({ session }) =>
      session.transaction("sessionSnoozes.set", (tx) =>
        Effect.gen(function* () {
          const owner = yield* requireListed(tx, chat);
          yield* tx.execute(
            (db) =>
              db
                .insert(sessionSnoozes)
                .values({
                  workspaceId: chat.workspaceId,
                  chatKey: handoffChatKey(chat),
                  ...owner,
                  snoozedAt,
                  wakeAt,
                })
                .onConflictDoUpdate({
                  target: [sessionSnoozes.workspaceId, sessionSnoozes.chatKey],
                  set: { snoozedAt, wakeAt },
                }),
            "sessionSnoozes.write",
          );
        }),
      ),
    ),
  // A closed workspace still ends its snoozes at their wake time, so these calls admit any
  // workspace. A removed workspace has no rows.
  remove: (chat) =>
    withHostDatabase("sessionSnoozes.remove", (session) =>
      session
        .execute(
          (db) => db.delete(sessionSnoozes).where(snoozeScope(chat)).returning(),
          "sessionSnoozes.remove",
        )
        .pipe(Effect.flatMap(decodeRows)),
    ).pipe(Effect.map((rows) => rows[0] ?? null)),
  list: (scope) =>
    contextProvider(scope, "sessionSnoozes.list", ({ session }) =>
      session
        .execute(
          (db) =>
            db
              .select()
              .from(sessionSnoozes)
              .where(eq(sessionSnoozes.workspaceId, scope.workspaceId)),
          "sessionSnoozes.list",
        )
        .pipe(Effect.flatMap(decodeRows)),
    ),
  listAll: () =>
    withHostDatabase("sessionSnoozes.listAll", (session) =>
      session
        .execute((db) => db.select().from(sessionSnoozes), "sessionSnoozes.listAll")
        .pipe(Effect.flatMap(decodeRows)),
    ),
  removeDue: (now) =>
    withHostDatabase("sessionSnoozes.removeDue", (session) =>
      session.execute(
        (db) =>
          db
            .delete(sessionSnoozes)
            .where(and(isNotNull(sessionSnoozes.wakeAt), lte(sessionSnoozes.wakeAt, now))),
        "sessionSnoozes.removeDue",
      ),
    ).pipe(Effect.asVoid),
});
