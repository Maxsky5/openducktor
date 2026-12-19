import type { AgentChatRef, SessionSnooze } from "@openducktor/contracts";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { Effect } from "effect";
import { handoffChatKey, parseHandoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import type { SessionSnoozeStorePort } from "../../ports/session-snooze-store-port";
import { sessionSnoozes } from "./sqlite-host-database-schema";
import type {
  SqliteHostDatabaseProvider,
  SqliteTaskRepositoryContextProvider,
} from "./sqlite-task-repository-context";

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
        const chat = parseHandoffChatKey(row.chatKey);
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
          const owner =
            chat.kind === "workspace_session"
              ? { workspaceSessionId: chat.sessionId, taskId: null }
              : { workspaceSessionId: null, taskId: chat.taskId };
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
