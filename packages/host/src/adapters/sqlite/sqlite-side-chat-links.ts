import type { WorkspaceSessionStoreRef } from "../../ports/workspace-session-store-port";
import {
  subagentBindingSchema,
  handoffContextPrefixSchema,
  handoffNativeSessionSchema,
  type AgentChatRef,
  type AgentSessionRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { and, eq, isNull, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { handoffChatKey, parseHandoffChatKey } from "../../domain/handoff-chat-key";
import { HostValidationError } from "../../effect/host-errors";
import type {
  SideChatCopy,
  SideChatRow,
  SideChatStorePort,
} from "../../ports/side-chat-store-port";
import {
  type HostDatabaseSession,
  sideChats,
  taskSessions,
  runtimeHandoffs,
  workspaceSessions,
} from "./sqlite-host-database-schema";

export const savedDelegationSchema = z.strictObject({
  firstRunId: z.string().min(1),
  clientRequestId: z.string().trim().min(1),
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  binding: subagentBindingSchema,
});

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

/** Keeps the chats of one workspace that are not side chats. SQLite reads the inner list once. */
export const ordinaryWorkspaceSession = (workspaceId: string) =>
  sql`${workspaceSessions.id} not in (
  select ${sideChats.workspaceSessionId} from ${sideChats}
  where ${sideChats.workspaceId} = ${workspaceId} and ${sideChats.workspaceSessionId} is not null
)`;

/**
 * Matches a chat with its own side chat row. The key is the text of `handoffChatKey`, so the unique
 * index on `child_key` finds the row. `workspace_session_id` has no index.
 */
export const workspaceSideChat = and(
  eq(sideChats.workspaceId, workspaceSessions.workspaceId),
  sql`${sideChats.childKey} = json_object(
    'workspaceId', ${workspaceSessions.workspaceId},
    'kind', 'workspace_session',
    'sessionId', ${workspaceSessions.id}
  )`,
);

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
          const parent = parseHandoffChatKey(row.parentKey);
          const child = parseHandoffChatKey(row.childKey);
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
          if (row.delegation !== null)
            link.delegation = savedDelegationSchema.parse(row.delegation);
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

export const findSideChatBySession = (
  tx: HostDatabaseSession,
  ref: Parameters<SideChatStorePort["findBySession"]>[0],
) =>
  Effect.gen(function* () {
    const matches = (table: typeof workspaceSessions | typeof taskSessions) =>
      and(
        eq(table.workspaceId, ref.workspaceId),
        eq(table.runnerId, ref.runnerId),
        eq(table.runtimeKind, ref.runtimeKind),
        eq(table.externalSessionId, ref.externalSessionId),
        eq(table.workingDirectory, ref.workingDirectory),
      );
    const [chat] = yield* tx.execute(
      (db) =>
        db
          .select({ key: sideChats.childKey })
          .from(workspaceSessions)
          .innerJoin(sideChats, workspaceSideChat)
          .where(matches(workspaceSessions)),
      "sideChats.workspaceOwner",
    );
    if (chat)
      return (yield* readSideChatLinks(tx, ref, eq(sideChats.childKey, chat.key)))[0] ?? null;
    const [task] = yield* tx.execute(
      (db) =>
        db
          .select({ taskId: taskSessions.taskId, role: taskSessions.role })
          .from(taskSessions)
          .where(matches(taskSessions)),
      "sideChats.taskOwner",
    );
    if (task) {
      const first = {
        runtimeKind: ref.runtimeKind,
        workingDirectory: ref.workingDirectory,
        externalSessionId: ref.externalSessionId,
      };
      const link = yield* readSideChatLink(tx, { ...ref, ...task, kind: "task_session", first });
      if (link) return link;
    }
    const [handoff] = yield* tx.execute(
      (db) =>
        db
          .select()
          .from(runtimeHandoffs)
          .where(
            and(
              eq(runtimeHandoffs.workspaceId, ref.workspaceId),
              eq(runtimeHandoffs.runnerId, ref.runnerId),
              eq(runtimeHandoffs.workingDirectory, ref.workingDirectory),
              or(
                and(
                  eq(runtimeHandoffs.targetRuntime, ref.runtimeKind),
                  eq(runtimeHandoffs.targetSessionId, ref.externalSessionId),
                ),
                and(
                  eq(runtimeHandoffs.sourceRuntime, ref.runtimeKind),
                  eq(runtimeHandoffs.sourceSessionId, ref.externalSessionId),
                ),
              ),
            ),
          ),
      "sideChats.handoffOwner",
    );
    if (!handoff) return null;
    if (handoff.workspaceSessionId)
      return yield* readSideChatLink(tx, {
        ...ref,
        kind: "workspace_session",
        sessionId: handoff.workspaceSessionId,
      });
    const links = yield* readSideChatLinks(tx, ref, eq(sideChats.taskId, handoff.taskId ?? ""));
    return (
      links.find(
        ({ child }) =>
          child.kind === "task_session" &&
          child.role === handoff.taskRole &&
          child.first.runtimeKind === handoff.firstRuntime &&
          child.first.externalSessionId === handoff.firstSessionId &&
          child.first.workingDirectory === handoff.workingDirectory,
      ) ?? null
    );
  });

export const readWorkspaceSessionChildren = (
  tx: HostDatabaseSession,
  ref: WorkspaceSessionStoreRef,
) =>
  Effect.gen(function* () {
    const chat = { ...ref, kind: "workspace_session" } as const;
    if (yield* readSideChatLink(tx, chat))
      return yield* new HostValidationError({
        field: "sessionId",
        message: "Archive or restore a side chat from its parent session.",
      });
    const links = yield* readSideChatLinks(tx, ref, isNotNull(sideChats.workspaceSessionId));
    const children = new Map<string, typeof links>();
    for (const link of links) {
      const key = handoffChatKey(link.parent);
      const group = children.get(key) ?? [];
      group.push(link);
      children.set(key, group);
    }
    const descendants = new Set(children.get(handoffChatKey(chat)));
    for (const link of descendants)
      for (const child of children.get(handoffChatKey(link.child)) ?? []) descendants.add(child);
    return [...descendants];
  });
