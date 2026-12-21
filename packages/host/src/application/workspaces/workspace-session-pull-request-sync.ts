import {
  type PullRequest,
  type SessionPullRequestMergeAction,
  type WorkspaceRef,
  type WorkspaceSession,
  workspaceSessionWorktreeBranch,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { errorMessage, type HostError } from "../../effect/host-errors";
import type { GitProviderRepositoryError } from "../../ports/git-provider-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { isOpenPullRequest, pullRequestRecordsMatch } from "../pull-requests/pull-request-records";
import {
  findBranchPullRequest,
  type WorkspacePullRequestPass,
} from "../pull-requests/workspace-pull-request-pass";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import type { WorkspaceSessionService } from "./workspace-session-service";

/** A session whose pull request merged, but whose archive or worktree removal failed. */
export type SessionAutoArchiveFailure = {
  session: WorkspaceSession;
  message: string;
  failedAt: string;
};

export type WorkspaceSessionPullRequestSyncDependencies = {
  store: Pick<WorkspaceSessionStorePort, "listActive" | "setPullRequest">;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  sessions: Pick<WorkspaceSessionService, "archiveOnMergedPullRequest">;
  notifyArchived: (workspace: WorkspaceRef, session: WorkspaceSession) => void;
  notifyArchiveBlocked: (workspace: WorkspaceRef, failure: SessionAutoArchiveFailure) => void;
};

type SyncError = HostError | GitProviderRepositoryError | TaskStoreError;
type MergedSession = { session: WorkspaceSession; linked: PullRequest };

/**
 * The session step of the pull request sync of a workspace. It refreshes the open links, links
 * sessions to the open pull request of their branch, and applies the merge action of each session
 * whose pull request merged.
 */
export const createWorkspaceSessionPullRequestSync = ({
  store,
  settingsConfig,
  publishUpdated,
  sessions,
  notifyArchived,
  notifyArchiveBlocked,
}: WorkspaceSessionPullRequestSyncDependencies) => {
  // The sessions of each workspace whose archive failed in the last pass. Only a new failure
  // notifies. The map lasts while the host runs, like the failures of a merged task.
  const lastFailures = new Map<string, ReadonlySet<string>>();
  // The last commit of each merged pull request whose session wants its worktree removed. It never
  // changes after the merge, so a waiting session reads it once.
  const mergedHeads = new Map<string, string>();
  const readGlobalAction = settingsConfig
    .readGlobalConfig()
    .pipe(Effect.map(({ git }) => git.sessionPullRequestMergeAction));

  /** The last commit of a merged link. Null for a link of another provider or repository. */
  const readMergedHead = (pass: WorkspacePullRequestPass, linked: PullRequest) =>
    Effect.gen(function* () {
      const known = mergedHeads.get(linked.url);
      if (known !== undefined) return known;
      const head = (yield* pass.refreshLinked(linked))?.headOid ?? null;
      if (head !== null) mergedHeads.set(linked.url, head);
      return head;
    });

  /** The current state of an open link of this repository, from the open list when it has it. */
  const readOpenLink = (pass: WorkspacePullRequestPass, linked: PullRequest) =>
    Effect.gen(function* () {
      if (linked.providerId !== pass.providerId) return null;
      return (
        (yield* pass.openPullRequests).byUrl(linked.url) ?? (yield* pass.refreshLinked(linked))
      );
    });

  /** Refreshes and replaces the link of one session. Returns the link after the change. */
  const syncLink = (
    pass: WorkspacePullRequestPass,
    session: WorkspaceSession,
    branch: string,
  ): Effect.Effect<PullRequest | undefined, SyncError> =>
    Effect.gen(function* () {
      const linked = session.pullRequest;
      if (linked?.state === "merged") return linked;
      const current =
        linked && isOpenPullRequest(linked) ? yield* readOpenLink(pass, linked) : null;
      // A closed link, and a link of another provider or repository, stay until a match.
      const match =
        current === null || current.record.state === "closed_unmerged"
          ? yield* findBranchPullRequest(pass, branch, session.targetBranch)
          : undefined;
      const next = (match ?? current)?.record;
      if (!next || (linked && pullRequestRecordsMatch(next, linked))) return linked;
      const saved = yield* store.setPullRequest({
        workspaceId: pass.workspaceId,
        sessionId: session.id,
        pullRequest: next,
      });
      yield* publishUpdated(pass.workspaceId, saved);
      return next;
    });

  /** Applies the action to one merged session. Returns the message of a failed archive. */
  const applyMergeAction = (
    pass: WorkspacePullRequestPass,
    { session, linked }: MergedSession,
    action: Exclude<SessionPullRequestMergeAction, "keep">,
  ): Effect.Effect<string | null, SyncError> =>
    Effect.gen(function* () {
      const workspace = { workspaceId: pass.workspaceId };
      const mergedHeadOid =
        action === "archive_and_remove_worktree" ? yield* readMergedHead(pass, linked) : null;
      // An earlier archive of this pass can take long, so the global choice can be new.
      const globalAction = yield* readGlobalAction;
      // One session that cannot archive does not stop the other sessions.
      const result = yield* Effect.result(
        sessions.archiveOnMergedPullRequest({
          ...workspace,
          sessionId: session.id,
          action,
          globalAction,
          mergedHeadOid,
        }),
      );
      if (result._tag === "Failure") return errorMessage(result.failure);
      // `waiting` checks again in a later pass. `skipped`: another pass archived the session, or
      // the user changed its choice.
      if (result.success.outcome === "archived") {
        yield* publishUpdated(pass.workspaceId, result.success.session);
        notifyArchived(workspace, result.success.session);
      }
      return null;
    });

  const sync = (pass: WorkspacePullRequestPass): Effect.Effect<void, SyncError> =>
    Effect.gen(function* () {
      const workspace = { workspaceId: pass.workspaceId };
      const merged: MergedSession[] = [];
      for (const session of yield* store.listActive(workspace)) {
        const branch = workspaceSessionWorktreeBranch(session);
        // A draft has no agent yet, so it has no pull request of its own.
        if (branch === null || session.externalSessionId === null) continue;
        const linked = yield* syncLink(pass, session, branch);
        if (linked?.state === "merged") merged.push({ session, linked });
      }

      const failures = new Set<string>();
      if (merged.length > 0) {
        const globalAction = yield* readGlobalAction;
        for (const entry of merged) {
          const { session } = entry;
          const action = session.pullRequestMergeAction ?? globalAction;
          if (action === "keep") continue;
          const message = yield* applyMergeAction(pass, entry, action);
          if (message === null) continue;
          failures.add(session.id);
          if (lastFailures.get(pass.workspaceId)?.has(session.id)) continue;
          const failedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
          notifyArchiveBlocked(workspace, { session, message, failedAt });
        }
      }
      lastFailures.set(pass.workspaceId, failures);
    });

  return { sync };
};
