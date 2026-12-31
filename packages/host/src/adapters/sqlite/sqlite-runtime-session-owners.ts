import { toHostOperationError } from "../../effect/host-errors";
import { workspaces } from "./sqlite-host-settings-schema";
import { sqliteValues } from "./sqlite-parameters";
import { runtimeKindSchema } from "@openducktor/contracts";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { union } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import {
  delegatedOwner,
  workspaceDelegation,
  taskDelegation,
  taskHandoffMember,
} from "./sqlite-subagent-owners";
import { SqliteTaskStoreDataError } from "./sqlite-task-store-errors";
import type {
  RuntimeSessionOwner,
  RuntimeOwnerFilter,
} from "../../ports/workspace-session-store-port";

import {
  runtimeHandoffs,
  taskSessions,
  sideChats,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import { workspaceSessions } from "./sqlite-workspace-session-schema";

export const parseSavedRuntimeKind = (value: string) =>
  Effect.try({
    try: () => runtimeKindSchema.parse(value),
    catch: (cause) =>
      new SqliteTaskStoreDataError({
        field: "runtimeKind",
        message: "Invalid runtime kind in a saved session.",
        cause,
      }),
  });

export const listRuntimeSessionOwners = (
  session: HostDatabaseSession,
  workspaceIds: readonly string[],
  filter?: RuntimeOwnerFilter,
) =>
  Effect.gen(function* () {
    if (workspaceIds.length === 0 || filter?.externalSessionIds?.length === 0) return [];
    const rows = yield* session.execute(
      (db) =>
        union(
          db
            .select({
              delegated: delegatedOwner,
              workspaceId: workspaceSessions.workspaceId,
              runtimeKind: workspaceSessions.runtimeKind,
              runtimeProfileId: workspaceSessions.runtimeProfileId,
              externalSessionId: workspaceSessions.externalSessionId,
              ownerId: workspaceSessions.id,
              archived: sql<boolean>`${workspaceSessions.archivedAt} is not null`.mapWith(Boolean),
              role: sql<string | null>`null`,
              roleSnapshotId: workspaceSessions.roleSnapshotId,
            })
            .from(workspaceSessions)
            .leftJoin(sideChats, workspaceDelegation)
            .where(
              and(
                inArray(workspaceSessions.workspaceId, sqliteValues([...workspaceIds])),
                isNotNull(workspaceSessions.externalSessionId),
                filter?.runtimeKind && eq(workspaceSessions.runtimeKind, filter.runtimeKind),
                filter?.runnerId === undefined
                  ? undefined
                  : eq(workspaceSessions.runnerId, filter.runnerId),
                filter?.externalSessionIds &&
                  inArray(
                    workspaceSessions.externalSessionId,
                    sqliteValues(filter.externalSessionIds),
                  ),
              ),
            ),
          db
            .select({
              delegated: delegatedOwner,
              workspaceId: taskSessions.workspaceId,
              runtimeKind: taskSessions.runtimeKind,
              runtimeProfileId: taskSessions.runtimeProfileId,
              externalSessionId: taskSessions.externalSessionId,
              ownerId: taskSessions.taskId,
              archived: sql<boolean>`0`.mapWith(Boolean),
              role: taskSessions.role,
              roleSnapshotId: sql<string | null>`null`,
            })
            .from(taskSessions)
            .leftJoin(runtimeHandoffs, taskHandoffMember)
            .leftJoin(sideChats, taskDelegation)
            .where(
              and(
                inArray(taskSessions.workspaceId, sqliteValues([...workspaceIds])),
                filter?.runtimeKind && eq(taskSessions.runtimeKind, filter.runtimeKind),
                filter?.runnerId === undefined
                  ? undefined
                  : eq(taskSessions.runnerId, filter.runnerId),
                filter?.externalSessionIds &&
                  inArray(taskSessions.externalSessionId, sqliteValues(filter.externalSessionIds)),
              ),
            ),
          db
            .select({
              delegated: delegatedOwner,
              workspaceId: runtimeHandoffs.workspaceId,
              runtimeKind: runtimeHandoffs.sourceRuntime,
              runtimeProfileId: runtimeHandoffs.sourceRuntimeProfileId,
              externalSessionId: runtimeHandoffs.sourceSessionId,
              ownerId: workspaceSessions.id,
              archived: sql<boolean>`${workspaceSessions.archivedAt} is not null`.mapWith(Boolean),
              role: sql<string | null>`null`,
              roleSnapshotId: workspaceSessions.roleSnapshotId,
            })
            .from(runtimeHandoffs)
            .innerJoin(
              workspaceSessions,
              and(
                eq(workspaceSessions.workspaceId, runtimeHandoffs.workspaceId),
                eq(workspaceSessions.id, runtimeHandoffs.workspaceSessionId),
              ),
            )
            .leftJoin(sideChats, workspaceDelegation)
            .where(
              and(
                inArray(runtimeHandoffs.workspaceId, sqliteValues([...workspaceIds])),
                filter?.runtimeKind && eq(runtimeHandoffs.sourceRuntime, filter.runtimeKind),
                filter?.runnerId === undefined
                  ? undefined
                  : eq(runtimeHandoffs.runnerId, filter.runnerId),
                filter?.externalSessionIds &&
                  inArray(runtimeHandoffs.sourceSessionId, sqliteValues(filter.externalSessionIds)),
              ),
            ),
        ),
      "runtimeSessionOwners.list",
    );
    const owners: (RuntimeSessionOwner & { workspaceId: string })[] = [];
    for (const row of rows) {
      if (row.externalSessionId === null) continue;
      const runtimeKind = yield* parseSavedRuntimeKind(row.runtimeKind);
      owners.push({
        ...(row.delegated && { delegated: true }),
        workspaceId: row.workspaceId,
        runtimeKind,
        runtimeProfileId: row.runtimeProfileId,
        externalSessionId: row.externalSessionId,
        ...(row.role === null
          ? {
              kind: "workspace",
              sessionId: row.ownerId,
              archived: row.archived,
              roleSnapshotId: row.roleSnapshotId,
            }
          : { kind: "task", taskId: row.ownerId, role: row.role }),
      });
    }
    return owners;
  });

export const transferSessionOwners = (db: HostDatabaseSession, runnerId: string, ids: string[]) =>
  Effect.gen(function* () {
    const rows = yield* db.execute(
      (d) => d.select({ id: workspaces.workspaceId }).from(workspaces),
      "transfer.workspaces",
    );
    return yield* listRuntimeSessionOwners(
      db,
      rows.map((r) => r.id),
      { runtimeKind: "opencode", runnerId, externalSessionIds: ids },
    ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "transfer.owners")));
  });
