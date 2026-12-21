import {
  type SessionPullRequestMergeAction,
  type WorkspaceSession,
  type WorkspaceSessionActivity,
  workspaceSessionActivitySchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";

/** The record changes of the Workspace Session store that have rules of their own. */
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
