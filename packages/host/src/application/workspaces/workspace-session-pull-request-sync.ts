import {
  effectiveWorkspaceSessionTargetBranch,
  type PullRequest,
  type WorkspaceRef,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { checkoutBranch } from "../../domain/task/task-branch-policy";
import { errorMessage, HostDependencyError, type HostError } from "../../effect/host-errors";
import type { GitProviderRepositoryError } from "../../ports/git-provider-errors";
import type { ProviderPullRequest } from "../../ports/git-provider-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { SessionAutoArchiveFailure } from "../notifications/session-archive-occurrences";
import type { WorkspacePullRequestPass } from "../pull-requests/workspace-pull-request-pass";
import { pullRequestRecordsMatch } from "../tasks/support/pull-request-records-match";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import type { WorkspaceSessionService } from "./workspace-session-service";

export type WorkspaceSessionPullRequestSyncDependencies = {
  store: Pick<WorkspaceSessionStorePort, "listActive" | "setPullRequest">;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  sessions: Pick<WorkspaceSessionService, "archiveOnMergedPullRequest">;
  notifyArchived: (workspace: WorkspaceRef, session: WorkspaceSession) => void;
  notifyArchiveBlocked: (workspace: WorkspaceRef, failure: SessionAutoArchiveFailure) => void;
};

type WorktreeSession = WorkspaceSession & {
  executionTarget: Extract<WorkspaceSession["executionTarget"], { kind: "local_worktree" }> & {
    branchName: string;
  };
};

const isOpen = (pullRequest: PullRequest) =>
  pullRequest.state === "open" || pullRequest.state === "draft";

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
  const mergedHeads = new Map<string, string | null>();
  const readGlobalAction = settingsConfig
    .readGlobalConfig()
    .pipe(Effect.map(({ git }) => git.sessionPullRequestMergeAction));

  /** The last commit of a merged link. Null for a link of another provider or repository. */
  const readMergedHead = (
    pass: WorkspacePullRequestPass,
    linked: PullRequest,
    read: ProviderPullRequest | undefined,
  ) =>
    Effect.gen(function* () {
      const known = mergedHeads.get(linked.url);
      if (known !== undefined) return known;
      if (linked.providerId !== pass.providerId) return null;
      const current =
        read ??
        (yield* pass.pullRequests.refresh({
          repoConfig: pass.repoConfig,
          linkedPullRequest: linked,
        }));
      const head = current.record.url === linked.url ? (current.headOid ?? null) : null;
      mergedHeads.set(linked.url, head);
      return head;
    });

  const sync = (
    pass: WorkspacePullRequestPass,
  ): Effect.Effect<void, HostError | GitProviderRepositoryError | TaskStoreError> =>
    Effect.gen(function* () {
      const workspace = { workspaceId: pass.workspaceId };
      const candidates = (yield* store.listActive(workspace)).filter(
        (session): session is WorktreeSession =>
          // A draft has no agent yet, so it has no pull request of its own.
          session.externalSessionId !== null &&
          session.executionTarget.kind === "local_worktree" &&
          session.executionTarget.branchName !== null,
      );
      // Only a session without its own target reads the default. A session whose target is
      // unknown gets no new link.
      const defaultTarget = yield* Effect.cached(
        requireShared(pass.repoSettings, DEFAULT_TARGET_SETTINGS).pipe(
          Effect.map(({ defaultTargetBranch }) => ({ known: true, branch: defaultTargetBranch })),
          Effect.orElseSucceed(() => ({ known: false, branch: null })),
        ),
      );
      // A link that left the open list merged or closed. Sessions on one branch read it once.
      const reads = new Map<string, ProviderPullRequest>();
      const readLinked = (linked: PullRequest) =>
        Effect.gen(function* () {
          const listed = (yield* pass.openPullRequests).byUrl(linked.url);
          if (listed) return listed;
          const cached = reads.get(linked.url);
          if (cached) return cached;
          const read = yield* pass.pullRequests.refresh({
            repoConfig: pass.repoConfig,
            linkedPullRequest: linked,
          });
          reads.set(linked.url, read);
          return read;
        });
      const save = (session: WorkspaceSession, pullRequest: PullRequest) =>
        store
          .setPullRequest({ ...workspace, sessionId: session.id, pullRequest })
          .pipe(Effect.tap((saved) => publishUpdated(pass.workspaceId, saved)));

      const merged: { session: WorkspaceSession; linked: PullRequest }[] = [];
      for (const session of candidates) {
        let linked = session.pullRequest;
        // A link of another provider, or of another repository with the same number, is foreign.
        // The pass never refreshes or saves it again.
        let foreign = linked !== undefined && linked.providerId !== pass.providerId;
        if (linked && isOpen(linked) && !foreign) {
          const read = yield* readLinked(linked);
          if (read.record.url !== linked.url) {
            foreign = true;
          } else {
            if (!pullRequestRecordsMatch(read.record, linked)) yield* save(session, read.record);
            linked = read.record;
          }
        }
        const canLink =
          linked === undefined ||
          linked.state === "closed_unmerged" ||
          (foreign && linked.state !== "merged");
        if (canLink) {
          const repoDefault = session.targetBranch ? null : yield* defaultTarget;
          const effective = effectiveWorkspaceSessionTargetBranch(
            "local_worktree",
            session.targetBranch,
            repoDefault?.branch ?? null,
          );
          const branch = session.executionTarget.branchName;
          // A session without an effective target is checked. One on its target is not.
          if (
            repoDefault?.known !== false &&
            (!effective || checkoutBranch(effective) !== branch)
          ) {
            const match = (yield* pass.openPullRequests).forBranch(branch);
            if (match) {
              yield* save(session, match.record);
              linked = match.record;
            }
          }
        }
        if (linked?.state === "merged") merged.push({ session, linked });
      }

      const failures = new Set<string>();
      if (merged.length > 0) {
        const globalAction = yield* readGlobalAction;
        for (const { session, linked } of merged) {
          const action = session.pullRequestMergeAction ?? globalAction;
          if (action === "keep") continue;
          const mergedHeadOid =
            action === "archive_and_remove_worktree"
              ? yield* readMergedHead(pass, linked, reads.get(linked.url))
              : null;
          // One session that cannot archive does not stop the other sessions.
          const result = yield* Effect.result(
            sessions.archiveOnMergedPullRequest({
              ...workspace,
              sessionId: session.id,
              action,
              // An earlier archive of this pass can take long, so the choice can be new.
              globalAction: yield* readGlobalAction,
              mergedHeadOid,
            }),
          );
          if (result._tag === "Failure") {
            failures.add(session.id);
            if (lastFailures.get(pass.workspaceId)?.has(session.id)) continue;
            const failedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
            notifyArchiveBlocked(workspace, {
              session,
              message: errorMessage(result.failure),
              failedAt,
            });
            continue;
          }
          // `waiting` checks again in a later pass. `skipped`: another pass archived the session, or
          // the user changed its choice.
          if (result.success.outcome !== "archived") continue;
          yield* publishUpdated(pass.workspaceId, result.success.session);
          notifyArchived(workspace, result.success.session);
        }
      }
      lastFailures.set(pass.workspaceId, failures);
    });

  return { sync };
};

export type WorkspaceSessionPullRequestSync = ReturnType<
  typeof createWorkspaceSessionPullRequestSync
>;

/**
 * The session step of the task sync loop. The loop starts before the session services exist, so
 * the composition attaches the sync later. A pass before that fails with an actionable error.
 */
export const createDeferredWorkspaceSessionPullRequestSync = () => {
  let target: WorkspaceSessionPullRequestSync | undefined;
  return {
    attach: (sync: WorkspaceSessionPullRequestSync) => {
      target = sync;
    },
    sync: (pass: WorkspacePullRequestPass) =>
      target
        ? target.sync(pass)
        : Effect.fail(
            new HostDependencyError({
              dependency: "workspace session pull request sync",
              message: "The session pull request sync is not ready. Retry the pull request sync.",
            }),
          ),
  };
};
