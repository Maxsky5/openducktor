import {
  type SessionPullRequestMergeAction,
  type WorkspaceSession,
  type WorkspaceSessionActivity,
  workspaceSessionActivitySchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { WorktreeOrigin } from "../../ports/workspace-session-store-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { requireWorkspaceTarget } from "../../domain/workspace-sessions/workspace-session-target";
import {
  encodeWorkspaceSessionRecord,
  validateWorkspaceSessionRecord,
} from "./sqlite-workspace-session-reads";
import { workspaceSessions } from "./sqlite-workspace-session-schema";

// The record changes of the Workspace Session store that have rules of their own.

export const parseActivity = (value: WorkspaceSessionActivity) =>
  Effect.try({
    try: () => workspaceSessionActivitySchema.parse(value),
    catch: (cause) =>
      new HostValidationError({ message: "Invalid Workspace Session activity.", cause }),
  });

export const withActivityTimestamps = (current: WorkspaceSession, occurredAt: number) => ({
  ...current,
  updatedAt: Math.max(current.updatedAt, occurredAt),
  lastActivityAt: Math.max(current.lastActivityAt ?? current.createdAt, occurredAt),
});

export const withPullRequestMergeAction = (
  session: WorkspaceSession,
  action: SessionPullRequestMergeAction | null,
): WorkspaceSession => {
  const { pullRequestMergeAction: _previous, ...rest } = session;
  return action === null ? rest : { ...rest, pullRequestMergeAction: action };
};

/** Checks and inserts a new record in the transaction of the caller. */
export const insertWorkspaceSession = (
  transaction: HostDatabaseSession,
  input: {
    workspaceId: string;
    session: WorkspaceSession;
    worktreeOrigin?: WorktreeOrigin | undefined;
  },
) =>
  Effect.gen(function* () {
    const record = yield* validateWorkspaceSessionRecord(input.session);
    yield* requireWorkspaceTarget(input.workspaceId, record.executionTarget);
    yield* transaction.execute(
      (database) =>
        database.insert(workspaceSessions).values({
          ...encodeWorkspaceSessionRecord(input.workspaceId, record),
          worktreeOrigin: input.worktreeOrigin ?? null,
        }),
      "workspaceSessionStore.create",
    );
    return record;
  });
