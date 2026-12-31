import {
  WORKSPACE_SESSION_ARCHIVE_LIMIT,
  type WorkspaceSession,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, replaceEqualDeep, skipToken } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

import { createSessionListQueries } from "./session-list-queries";

const { sessionQueryOptions, retainUpdate } = createSessionListQueries<WorkspaceSession>();

const applyRecord = (
  records: WorkspaceSession[],
  session: WorkspaceSession,
  archived: boolean,
): WorkspaceSession[] => {
  const next = records.filter((entry) => entry.id !== session.id);
  if ((session.archivedAt !== null) === archived) next.push(session);
  next.sort((left, right) =>
    archived ? (right.archivedAt ?? 0) - (left.archivedAt ?? 0) : right.updatedAt - left.updatedAt,
  );
  return archived ? next.slice(0, WORKSPACE_SESSION_ARCHIVE_LIMIT) : next;
};

export const workspaceSessionQueryKeys = {
  all: ["workspace-sessions"] as const,
  ids: (workspaceId: string) => ["workspace-sessions", workspaceId, "ids"] as const,
  list: (workspaceId: string, archived: boolean) =>
    ["workspace-sessions", workspaceId, archived ? "archived" : "active"] as const,
};

export const workspaceSessionListQueryOptions = (workspaceId: string, archived = false) =>
  sessionQueryOptions(
    workspaceSessionQueryKeys.list(workspaceId, archived),
    (client) =>
      archived
        ? connectionHost(client).workspaceSessionListArchived(workspaceId)
        : connectionHost(client).workspaceSessionListActive(workspaceId),
    (records, session) => applyRecord(records, session, archived),
    ({ id }) => id,
  );

const includeSessionId = (ids: string[], session: WorkspaceSession): string[] =>
  ids.includes(session.id) ? ids : [...ids, session.id];

export const workspaceSessionIdsQueryOptions = (workspaceId: string) =>
  sessionQueryOptions(
    workspaceSessionQueryKeys.ids(workspaceId),
    (client) => connectionHost(client).workspaceSessionIdsList(workspaceId),
    includeSessionId,
    (id) => id,
  );

/**
 * Apply ordered metadata and retain it for any older snapshot still in flight. Returns the record
 * that the cached lists held before.
 */
export const updateWorkspaceSessionQueries = (
  queryClient: QueryClient,
  workspaceId: string,
  session: WorkspaceSession,
): WorkspaceSession | undefined => {
  const previous = [false, true]
    .flatMap(
      (archived) =>
        queryClient.getQueryData<WorkspaceSession[]>(
          workspaceSessionQueryKeys.list(workspaceId, archived),
        ) ?? [],
    )
    .find((record) => record.id === session.id);
  const ownershipChanged =
    previous === undefined ||
    (previous.archivedAt === null) !== (session.archivedAt === null) ||
    replaceEqualDeep(previous.executionTarget, session.executionTarget) !==
      previous.executionTarget;
  const titleChanged =
    previous !== undefined &&
    (previous.manualTitle?.trim() || previous.generatedTitle) !==
      (session.manualTitle?.trim() || session.generatedTitle);
  if (ownershipChanged || titleChanged) {
    void queryClient.invalidateQueries({ queryKey: ["workspace-session-archive-preview"] });
  }
  const idsKey = workspaceSessionQueryKeys.ids(workspaceId);
  for (const queryKey of [
    idsKey,
    workspaceSessionQueryKeys.list(workspaceId, false),
    workspaceSessionQueryKeys.list(workspaceId, true),
  ]) {
    retainUpdate(queryClient, queryKey, session.id, session);
  }
  // One record cannot establish completeness after a failed ID read.
  if (queryClient.getQueryState(idsKey)?.status === "success") {
    queryClient.setQueryData<string[]>(idsKey, (ids) =>
      ids ? includeSessionId(ids, session) : undefined,
    );
  }
  for (const archived of [false, true]) {
    queryClient.setQueryData<WorkspaceSession[]>(
      workspaceSessionQueryKeys.list(workspaceId, archived),
      (current) => current && applyRecord(current, session, archived),
    );
  }
  return previous;
};

/**
 * Applies the record that a launch reports, and returns the record of the cached list. The record
 * stream owns a bound record, because a launch can report the same session again with older data.
 */
export const applyLaunchedWorkspaceSession = (
  queryClient: QueryClient,
  workspaceId: string,
  record: WorkspaceSession,
): WorkspaceSession => {
  for (const archived of [false, true]) {
    const cached = queryClient
      .getQueryData<WorkspaceSession[]>(workspaceSessionQueryKeys.list(workspaceId, archived))
      ?.find((entry) => entry.id === record.id);
    // `updatedAt` measures message activity, not edits, so it cannot tell which record is newer.
    if (cached?.externalSessionId) return cached;
  }
  updateWorkspaceSessionQueries(queryClient, workspaceId, record);
  return record;
};

export const customAgentRolesQueryOptions = () =>
  queryOptions({
    queryKey: ["custom-agent-roles"] as const,
    queryFn: ({ client }) => connectionHost(client).customAgentRoleList(),
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

/** Worktrees that New chat can use. Each open of the selector reads them again. */
export const workspaceSessionWorktreesQueryOptions = (scope: RunnerWorkspaceRef | null) =>
  queryOptions({
    queryKey: [
      "workspace-session-worktrees",
      scope?.workspaceId ?? null,
      scope?.runnerId ?? null,
    ] as const,
    queryFn: scope
      ? ({ client }) =>
          connectionHost(client).workspaceSessionWorktreesList({
            runnerId: scope.runnerId,
            workspaceId: scope.workspaceId,
          })
      : skipToken,
    staleTime: 0,
    retry: false,
  });
