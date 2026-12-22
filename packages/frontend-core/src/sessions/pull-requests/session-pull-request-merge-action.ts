import {
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  sessionPullRequestMergeActionSchema,
  type SessionPullRequestMergeAction,
  type WorkspaceSession,
  workspaceSessionWorktreeBranch,
} from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useHostClient } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { updateWorkspaceSessionQueries } from "../../queries/workspace-sessions";

/** The label of the choice of one session. */
export const SESSION_PULL_REQUEST_MERGE_ACTION_LABEL = "When the pull request merges";
/** The label of the choice in a narrow row. */
export const SESSION_PULL_REQUEST_MERGE_ACTION_SHORT_LABEL = "When PR merges";
/** The label of the global Git setting. */
export const GLOBAL_SESSION_PULL_REQUEST_MERGE_ACTION_LABEL = "When a session pull request merges";

const LABELS = {
  keep: "Keep session",
  archive: "Archive session",
  archive_and_remove_worktree: "Archive session and remove worktree",
} satisfies Record<SessionPullRequestMergeAction, string>;

/** The value of a narrow row, next to a label that names the pull request merge. */
const SHORT_LABELS = {
  keep: "Keep",
  archive: "Archive",
  archive_and_remove_worktree: "Archive, remove worktree",
} satisfies Record<SessionPullRequestMergeAction, string>;

const DESCRIPTIONS = {
  keep: "The session stays as it is.",
  archive: "Keeps the worktree and branch.",
  archive_and_remove_worktree: "Keeps a branch with unmerged commits.",
} satisfies Record<SessionPullRequestMergeAction, string>;

/** The options of the global setting. Each session also has a default choice. */
export const SESSION_PULL_REQUEST_MERGE_ACTION_OPTIONS =
  sessionPullRequestMergeActionSchema.options.map((value) => ({
    value,
    label: LABELS[value],
    shortLabel: SHORT_LABELS[value],
    description: DESCRIPTIONS[value],
  }));

export type SessionPullRequestMergeChoice = {
  value: "default" | SessionPullRequestMergeAction;
  label: string;
  shortLabel: string;
  description: string;
};

/** The choice that follows the global setting. It names the setting once it loads. */
export const defaultSessionPullRequestMergeChoice = (
  globalAction: SessionPullRequestMergeAction | undefined,
): SessionPullRequestMergeChoice => ({
  value: "default",
  label: globalAction === undefined ? "Default" : `Default (${LABELS[globalAction]})`,
  shortLabel: globalAction === undefined ? "Default" : `Default · ${SHORT_LABELS[globalAction]}`,
  description: "Follows the global Git setting.",
});

/** Only a session that is not archived and works in a worktree with a branch has the choice. */
export const sessionHasPullRequestMergeChoice = (record: WorkspaceSession): boolean =>
  record.archivedAt === null && workspaceSessionWorktreeBranch(record) !== null;

/** The global Git setting that a session with the default choice follows. Undefined while it loads. */
const useGlobalSessionPullRequestMergeAction = (enabled: boolean) =>
  useQuery({
    ...settingsSnapshotQueryOptions(),
    enabled,
    select: (snapshot) => snapshot.git.sessionPullRequestMergeAction,
  }).data;

/**
 * The merge choice of one session. Null for no session, for a session without the choice, and on a
 * host without session pull requests.
 */
export function useSessionPullRequestMergeAction(
  workspaceId: string,
  record: WorkspaceSession | null,
) {
  const capable = useHostCapability(REMOTE_SESSION_PULL_REQUESTS_CAPABILITY);
  const session =
    capable && record !== null && sessionHasPullRequestMergeChoice(record) ? record : null;
  const globalAction = useGlobalSessionPullRequestMergeAction(session !== null);
  const host = useHostClient();
  const queryClient = useQueryClient();
  if (session === null) return null;
  const byDefault = defaultSessionPullRequestMergeChoice(globalAction);
  const own = SESSION_PULL_REQUEST_MERGE_ACTION_OPTIONS.find(
    ({ value }) => value === session.pullRequestMergeAction,
  );
  return {
    choices: [byDefault, ...SESSION_PULL_REQUEST_MERGE_ACTION_OPTIONS],
    selected: own ?? byDefault,
    /** Rejects with the host reason. */
    save: async (choice: SessionPullRequestMergeChoice): Promise<void> => {
      const saved = await host.workspaceSessionSetPullRequestMergeAction({
        workspaceId,
        sessionId: session.id,
        pullRequestMergeAction: choice.value === "default" ? null : choice.value,
      });
      updateWorkspaceSessionQueries(queryClient, workspaceId, saved);
    },
  };
}

export type SessionPullRequestMergeControl = NonNullable<
  ReturnType<typeof useSessionPullRequestMergeAction>
>;
