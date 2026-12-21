import {
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  sessionPullRequestMergeActionSchema,
  type SessionPullRequestMergeAction,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useHostClient } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { updateWorkspaceSessionQueries } from "../../queries/workspace-sessions";

/** The label of the choice of one session. */
export const SESSION_PULL_REQUEST_MERGE_ACTION_LABEL = "When the pull request merges";
/** The label of the global Git setting. */
export const GLOBAL_SESSION_PULL_REQUEST_MERGE_ACTION_LABEL = "When a session pull request merges";

export const SESSION_PULL_REQUEST_MERGE_ACTION_LABELS = {
  keep: "Keep session",
  archive: "Archive session",
  archive_and_remove_worktree: "Archive session and remove worktree",
} satisfies Record<SessionPullRequestMergeAction, string>;

export const SESSION_PULL_REQUEST_MERGE_ACTION_DESCRIPTIONS = {
  keep: "Nothing changes. The badge shows the merged state.",
  archive: "Archives the session and keeps its worktree and branch.",
  archive_and_remove_worktree: "Archives the session and removes its worktree and local branch.",
} satisfies Record<SessionPullRequestMergeAction, string>;

export const SESSION_PULL_REQUEST_MERGE_ACTIONS = sessionPullRequestMergeActionSchema.options;

type SessionPullRequestMergeActionChoice = {
  key: "default" | SessionPullRequestMergeAction;
  /** Null follows the global setting. */
  value: SessionPullRequestMergeAction | null;
  label: string;
  description: string;
};

/** The choices of one session. The default choice names the global setting once it loads. */
export const sessionPullRequestMergeActionChoices = (
  globalAction: SessionPullRequestMergeAction | undefined,
): SessionPullRequestMergeActionChoice[] => [
  {
    key: "default",
    value: null,
    label:
      globalAction === undefined
        ? "Default"
        : `Default (${SESSION_PULL_REQUEST_MERGE_ACTION_LABELS[globalAction]})`,
    description: "Follows the global Git setting.",
  },
  ...SESSION_PULL_REQUEST_MERGE_ACTIONS.map((action) => ({
    key: action,
    value: action,
    label: SESSION_PULL_REQUEST_MERGE_ACTION_LABELS[action],
    description: SESSION_PULL_REQUEST_MERGE_ACTION_DESCRIPTIONS[action],
  })),
];

export const sessionPullRequestMergeActionChoiceKey = (
  value: SessionPullRequestMergeAction | undefined | null,
): SessionPullRequestMergeActionChoice["key"] => value ?? "default";

/** Only a session that is not archived and works in a worktree with a branch has the choice. */
export const sessionHasPullRequestMergeChoice = (record: WorkspaceSession): boolean =>
  record.archivedAt === null &&
  record.executionTarget.kind === "local_worktree" &&
  record.executionTarget.branchName !== null;

/** The global Git setting that a session with the Default choice follows. Undefined while it loads. */
const useGlobalSessionPullRequestMergeAction = (enabled = true) =>
  useQuery({
    ...settingsSnapshotQueryOptions(),
    enabled,
    select: (snapshot) => snapshot.git.sessionPullRequestMergeAction,
  });

/**
 * The merge choice of one session. `supported` is false for no session, for a session without the
 * choice, and on a host without session pull requests.
 */
export function useSessionPullRequestMergeAction(
  workspaceId: string,
  record: WorkspaceSession | null,
) {
  const capable = useHostCapability(REMOTE_SESSION_PULL_REQUESTS_CAPABILITY);
  const supported = capable && record !== null && sessionHasPullRequestMergeChoice(record);
  const globalAction = useGlobalSessionPullRequestMergeAction(supported).data;
  const host = useHostClient();
  const queryClient = useQueryClient();
  const sessionId = record?.id ?? null;
  /** Rejects with the host reason. */
  const setAction = useCallback(
    async (pullRequestMergeAction: SessionPullRequestMergeAction | null) => {
      if (sessionId === null) throw new Error("Open a session before you change its choice.");
      const session = await host.workspaceSessionSetPullRequestMergeAction({
        workspaceId,
        sessionId,
        pullRequestMergeAction,
      });
      updateWorkspaceSessionQueries(queryClient, workspaceId, session);
    },
    [host, queryClient, sessionId, workspaceId],
  );
  return {
    supported,
    value: record?.pullRequestMergeAction ?? null,
    choices: sessionPullRequestMergeActionChoices(globalAction),
    setAction,
  };
}
