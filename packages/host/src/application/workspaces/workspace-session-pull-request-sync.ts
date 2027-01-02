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
import { runnerSyncFailure } from "../tasks/sync/runner-sync-failure";
import type {
  PullRequestCheckout,
  PullRequestSync,
  PullRequestSyncOpening,
} from "../tasks/sync/pull-request-sync-target";
import type { WorkspacePullRequestPass } from "../pull-requests/workspace-pull-request-pass";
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
type MergedSession = {
  session: WorkspaceSession;
  linked: PullRequest;
  checkout: PullRequestCheckout;
};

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

  /** The last commit of a merged link. Null for a link of another provider or repository. */
  const readMergedHead = (pass: WorkspacePullRequestPass, linked: PullRequest) =>
    Effect.gen(function* () {
      const known = mergedHeads.get(linked.url);
      if (known !== undefined) return known;
      const head = (yield* pass.refreshLinked(linked))?.headOid ?? null;
      if (head !== null) mergedHeads.set(linked.url, head);
      return head;
    });

  /**
   * The last commit of the merged pull request of one session, outside a sync. Null when its pull
   * request is not merged, or when its checkout is not available.
   */
  const readMergedHeadOf = <E>(
    { pullRequest, runnerId }: WorkspaceSession,
    openPass: Effect.Effect<PullRequestSyncOpening, E>,
  ) =>
    Effect.gen(function* () {
      if (pullRequest?.state !== "merged") return null;
      const opening = yield* openPass;
      const checkout = opening.ran ? opening.pass.checkouts.get(runnerId) : null;
      if (!checkout) return null;
      return yield* checkout.run(
        Effect.flatMap(checkout.read, (pass) => readMergedHead(pass, pullRequest)),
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
        linked && isOpenPullRequest(linked) ? yield* pass.refreshOpenLinked(linked) : null;
      // A closed link, and a link of another provider or repository, stay until a match.
      const match =
        current === null || current.record.state === "closed_unmerged"
          ? yield* pass.findOpenForBranch(branch, session.targetBranch)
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
      // One session that cannot archive does not stop the other sessions.
      const result = yield* Effect.result(
        sessions.archiveOnMergedPullRequest({
          ...workspace,
          sessionId: session.id,
          action,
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

  const sync = (pass: PullRequestSync): Effect.Effect<void, SyncError> =>
    Effect.gen(function* () {
      const workspace = { workspaceId: pass.workspaceId };
      const merged: MergedSession[] = [];
      // A runner that failed stops only its own sessions. The sync reports it at the end.
      const runnerFailures = new Map<string, SyncError>();
      const active = yield* store.listActive(workspace);
      for (const session of active) {
        const branch = workspaceSessionWorktreeBranch(session);
        // A draft has no agent yet, so it has no pull request of its own.
        if (branch === null || session.externalSessionId === null) continue;
        const checkout = pass.checkouts.get(session.runnerId);
        if (!checkout) continue;
        if (runnerFailures.has(session.runnerId)) continue;
        const outcome = yield* Effect.result(
          checkout.run(Effect.flatMap(checkout.read, (owner) => syncLink(owner, session, branch))),
        );
        if (outcome._tag === "Failure") {
          runnerFailures.set(session.runnerId, outcome.failure);
          continue;
        }
        const linked = outcome.success;
        if (linked?.state === "merged") merged.push({ session, linked, checkout });
      }

      const lastFailed = lastFailures.get(pass.workspaceId);
      const failures = new Set<string>();
      if (merged.length > 0) {
        const globalAction = (yield* settingsConfig.readGlobalConfig()).git
          .sessionPullRequestMergeAction;
        for (const entry of merged) {
          const { session } = entry;
          const action = session.pullRequestMergeAction ?? globalAction;
          if (action === "keep") continue;
          if (runnerFailures.has(session.runnerId)) continue;
          const { checkout } = entry;
          const outcome = yield* Effect.result(
            checkout.run(
              Effect.flatMap(checkout.read, (owner) => applyMergeAction(owner, entry, action)),
            ),
          );
          if (outcome._tag === "Failure") {
            runnerFailures.set(session.runnerId, outcome.failure);
            continue;
          }
          const message = outcome.success;
          if (message === null) continue;
          failures.add(session.id);
          if (lastFailed?.has(session.id)) continue;
          const failedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
          notifyArchiveBlocked(workspace, { session, message, failedAt });
        }
      }
      // A session that this pass did not finish keeps its last failure, so it does not notify again.
      for (const { id, runnerId } of active)
        if (runnerFailures.has(runnerId) && lastFailed?.has(id)) failures.add(id);
      lastFailures.set(pass.workspaceId, failures);
      const failure = runnerSyncFailure("session-pull-request-sync", [...runnerFailures.values()]);
      if (failure) return yield* Effect.fail(failure);
    });

  return { sync, readMergedHeadOf };
};
