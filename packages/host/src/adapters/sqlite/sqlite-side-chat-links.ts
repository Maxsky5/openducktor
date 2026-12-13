import {
  agentChatRefSchema,
  handoffContextPrefixSchema,
  handoffNativeSessionSchema,
  type AgentChatRef,
  type AgentSessionRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import type { SideChatCopy, SideChatRow } from "../../ports/side-chat-store-port";
import {
  type HostDatabaseSession,
  sideChats,
  workspaceSessions,
} from "./sqlite-host-database-schema";

const copySchema = z.strictObject({
  partialHistory: z.boolean(),
  context: z.union([
    z.strictObject({
      source: handoffNativeSessionSchema,
      throughMessageId: z.string().min(1),
      throughPartId: z.string().min(1).optional(),
      visibleBytes: z.number().int().nonnegative(),
      digest: z.string().min(1),
    }),
    z.strictObject({ member: handoffNativeSessionSchema, prefix: handoffContextPrefixSchema }),
  ]),
});

/** Project native refs before storage so caller-only fields cannot enter a receipt. */
export const storedSideChatCopy = (copy: SideChatCopy | undefined) =>
  Effect.try({
    try: () => (copy ? copySchema.parse(copy) : null),
    catch: (cause) =>
      new HostValidationError({
        message: "Invalid side chat context. Start a new side chat.",
        cause,
      }),
  });

export const ordinaryWorkspaceSession = sql`not exists (
  select 1 from ${sideChats} where ${sideChats.workspaceId} = ${workspaceSessions.workspaceId}
    and ${sideChats.workspaceSessionId} = ${workspaceSessions.id}
)`;

export const sideChatScope = (ref: WorkspaceRef & { id: string }) =>
  and(eq(sideChats.workspaceId, ref.workspaceId), eq(sideChats.id, ref.id));

export const readSideChatLinks = (
  session: HostDatabaseSession,
  scope: WorkspaceRef,
  filter?: SQL,
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select()
          .from(sideChats)
          .where(and(eq(sideChats.workspaceId, scope.workspaceId), filter)),
      "sideChats.read",
    );
    return yield* Effect.try({
      try: () =>
        rows.map((row): SideChatRow => {
          const decode = (key: string) => agentChatRefSchema.parse(JSON.parse(key));
          const parent = decode(row.parentKey);
          const child = decode(row.childKey);
          if (
            parent.workspaceId !== scope.workspaceId ||
            child.workspaceId !== scope.workspaceId ||
            (child.kind === "task_session"
              ? parent.kind !== "task_session" ||
                child.taskId !== row.taskId ||
                parent.taskId !== row.taskId ||
                parent.role !== row.taskRole ||
                child.role !== row.taskRole
              : parent.kind !== "workspace_session" || child.sessionId !== row.workspaceSessionId)
          ) {
            throw new Error("The side chat does not match its saved owner.");
          }
          const link: SideChatRow = {
            workspaceId: scope.workspaceId,
            id: row.id,
            parent,
            child,
            firstMessageId: row.firstMessageId,
          };
          if (row.taskTitle !== null) link.taskTitle = row.taskTitle;
          if (row.copy !== null) link.copy = copySchema.parse(row.copy);
          return link;
        }),
      catch: (cause) =>
        new HostValidationError({
          message: "A saved side chat is invalid. Check the host database.",
          cause,
        }),
    });
  });

export const readSideChatLink = (tx: HostDatabaseSession, chat: AgentChatRef) =>
  readSideChatLinks(tx, chat, eq(sideChats.childKey, handoffChatKey(chat))).pipe(
    Effect.map((rows) => rows[0] ?? null),
  );

export const groupSideChatLinksByTask = (links: readonly SideChatRow[]) => {
  const groups = new Map<string, SideChatRow[]>();
  for (const link of links) {
    if (link.child.kind !== "task_session") continue;
    const { taskId } = link.child;
    const group = groups.get(taskId);
    if (group) group.push(link);
    else groups.set(taskId, [link]);
  }
  return groups;
};

export const indexTaskSideChats = (
  links: readonly SideChatRow[],
  scope: WorkspaceRef & { taskId: string },
  sessions: readonly AgentSessionRecord[],
) => {
  const members = new Map<string, SideChatRow>();
  const parents = new Set<string>();
  const chains = new Map<string, AgentSessionRecord[]>();
  const { workspaceId } = scope;
  // All sessions of one task run on its assigned runner.
  const runnerId = sessions[0]?.runnerId;
  const byKey = new Map(
    sessions.map((record) => [agentSessionRefKey({ ...record, workspaceId }), record]),
  );
  for (const link of links) {
    if (
      !runnerId ||
      link.child.kind !== "task_session" ||
      link.parent.kind !== "task_session" ||
      link.child.taskId !== scope.taskId
    )
      continue;
    parents.add(agentSessionRefKey({ ...link.parent.first, runnerId, workspaceId }));
    const first = agentSessionRefKey({ ...link.child.first, runnerId, workspaceId });
    members.set(first, link);
    const root = byKey.get(first);
    if (!root) continue;
    const chain = [root];
    for (const { to, runnerId: targetRunner } of root.handoff?.links ?? []) {
      const key = agentSessionRefKey({ ...to, runnerId: targetRunner, workspaceId });
      members.set(key, link);
      const record = byKey.get(key);
      if (record) chain.push(record);
    }
    if (chain.length === (root.handoff?.links.length ?? 0) + 1) chains.set(link.id, chain);
  }
  const owner = (record: AgentSessionRecord) =>
    members.get(agentSessionRefKey({ ...record, workspaceId }));
  return { parents, owner, chains, roots: () => sessions.filter((record) => !owner(record)) };
};

export const acceptSideChat = (
  tx: HostDatabaseSession,
  link: SideChatRow,
  firstMessageId: string,
  copy?: SideChatCopy,
) =>
  Effect.gen(function* () {
    if (link.firstMessageId !== null) return false;
    if (link.copy && (!copy || !("member" in copy.context)))
      return yield* new HostValidationError({
        message: "The first side chat message needs a verified copy receipt.",
      });
    const receipt = yield* storedSideChatCopy(copy);
    yield* tx.execute(
      (db) =>
        db
          .update(sideChats)
          .set({ firstMessageId, copy: receipt })
          .where(
            and(sideChatScope({ ...link.child, id: link.id }), isNull(sideChats.firstMessageId)),
          ),
      "sideChats.accept",
    );
    return true;
  });
