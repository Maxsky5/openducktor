import type { SubagentActivation } from "@openducktor/contracts";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { sideChats, runtimeHandoffs, taskSessions } from "./sqlite-host-database-schema";
import { savedDelegationSchema, workspaceSideChat } from "./sqlite-side-chat-links";
import { SqliteTaskStoreDataError } from "./sqlite-task-store-errors";

export const workspaceDelegation = and(workspaceSideChat, isNotNull(sideChats.delegation));

// Task handoffs store a separate row for each native member. Only the first owns the link.
export const taskHandoffMember = and(
  eq(runtimeHandoffs.workspaceId, taskSessions.workspaceId),
  eq(runtimeHandoffs.targetRuntime, taskSessions.runtimeKind),
  eq(runtimeHandoffs.targetSessionId, taskSessions.externalSessionId),
  eq(runtimeHandoffs.taskId, taskSessions.taskId),
  eq(runtimeHandoffs.taskRole, taskSessions.role),
  eq(runtimeHandoffs.workingDirectory, taskSessions.workingDirectory),
);

// The key is the text of `handoffChatKey`, so the unique index on `child_key` finds the row.
export const taskDelegation = and(
  eq(sideChats.workspaceId, taskSessions.workspaceId),
  sql`${sideChats.childKey} = json_object(
    'workspaceId', ${taskSessions.workspaceId},
    'kind', 'task_session',
    'taskId', ${taskSessions.taskId},
    'role', ${taskSessions.role},
    'first', json_object(
      'runtimeKind', coalesce(${runtimeHandoffs.firstRuntime}, ${taskSessions.runtimeKind}),
      'workingDirectory', ${taskSessions.workingDirectory},
      'externalSessionId', coalesce(${runtimeHandoffs.firstSessionId}, ${taskSessions.externalSessionId})
    )
  )`,
  isNotNull(sideChats.delegation),
);

export const delegatedOwner = sql<boolean>`${sideChats.id} is not null`.mapWith(Boolean);
export const delegationFields = { subagentId: sideChats.id, delegation: sideChats.delegation };

export const readActivation = (
  row: Pick<typeof sideChats.$inferSelect, "delegation"> & { subagentId: string | null },
): Effect.Effect<SubagentActivation | undefined, SqliteTaskStoreDataError> => {
  if (row.subagentId === null) return Effect.succeed(undefined);
  const parsed = savedDelegationSchema.safeParse(row.delegation);
  if (!parsed.success)
    return Effect.fail(
      new SqliteTaskStoreDataError({
        field: "delegation",
        message: "Cannot load the saved permissions of this subagent.",
        cause: parsed.error,
      }),
    );
  return Effect.succeed({ subagentId: row.subagentId, binding: parsed.data.binding });
};
