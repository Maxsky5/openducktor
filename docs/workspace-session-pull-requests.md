# Workspace Session pull requests

The pull request sync of each workspace links pull requests to Workspace Sessions from their branch. It runs every five minutes and on a manual sync. It runs in the same pass as the [task pull request sync](task-workflow-actions.md), after the task step.

## Pass

`openPullRequestSync` in `packages/host/src/application/tasks/sync/pull-request-sync-target.ts` resolves the Git provider once per workspace. Each online checkout has its own pass because its remotes, repository path and default target can differ. The sync defers work on offline runners. A provider that is not configured or is disabled skips the pass.

Each checkout reads the open pull requests of the repository at most once, at the first use. `PullRequestProviderPort.listOpen` reads all pages and leaves out each pull request whose source branch is not in the repository of the workspace, such as a fork. Tasks and sessions use the same list to find a new link, so the search for links sends no provider request for each session or task. The refresh of a linked open task still reads its pull request, as before.

`WorkspacePullRequestPass` answers three questions and hides its reads. `findOpenForBranch` finds the open pull request of a branch, and it reads the default target of the repository once. `refreshLinked` reads one linked pull request once for each URL. `refreshOpenLinked` first looks in the list, and it calls `refreshLinked` only when the link is not there, because it merged or closed. Sessions with the same link share that read.

A failed provider read stops the sync of the workspace. Existing links stay.

## Sessions that the pass checks

`packages/host/src/application/workspaces/workspace-session-pull-request-sync.ts` checks each active session that has a native session and works in a worktree with a branch. A draft and a repository-root session take no part.

- The branch of a session is the `branchName` of its record.
- A session on its effective target branch gets no new link.
- A session without its own target reads the default target of the repository. When a broken settings file hides that target, the pass fails with the error of that file.

## Link rules

| Link of the session | Result |
|---|---|
| None | Links the one open or draft pull request of the branch |
| Open or draft | Refreshes from the list, else from one read |
| Closed without a merge | Stays until a new open pull request of the branch replaces it |
| Merged | Never changes |
| Of another provider, or a read returns another URL | Never refreshes. A new match replaces it, unless it is merged |

- When more than one open pull request uses the branch, the pass links none for that branch.
- Sessions on the same branch link the same pull request.
- Each saved change publishes `openducktor://workspace-session-updated`.

## Merge action

The effective merge action of a session is its `pullRequestMergeAction`, else the global `git.sessionPullRequestMergeAction`. The global value defaults to `keep`.

| Action | Result when the link is merged |
|---|---|
| `keep` | Nothing changes |
| `archive` | Archives the session and keeps its worktree and branch |
| `archive_and_remove_worktree` | Archives the session, and removes its worktree and local branch when no commit is lost |

`WorkspaceSessionService.archiveOnMergedPullRequest` applies the action in the operation gate of the session. It reuses the steps of a manual archive and returns one of these outcomes:

- `archived`: the session moved to Archived sessions.
- `waiting` with `busy`: an agent turn, a question, a permission request, a side chat, or a subagent has work, or messages wait in the queue of the session or a side chat. An archive deletes queued messages, so they also keep the session when the agent is stopped. The pass never stops an agent. This check comes first, so a working session costs no Git call in each pass.
- `waiting` with `uncommitted_changes`: the removal action found uncommitted changes in the worktree.
- `waiting` with `worktree_changed`: the worktree or its branch changed after the checks of the removal action.
- `skipped`: another pass archived the session first, or the choice changed after the pass read it. The archive reads the choice of the session and the global choice again in the gate.

A wait sends no notification, and each later pass checks again.

### Worktree removal

No user confirms this removal, so it runs only when no commit is lost. `workspace-session-merged-worktree.ts` checks these conditions in order:

1. The worktree exists and is on the branch of the session record. Otherwise the archive keeps the worktree and branch, also with uncommitted changes.
2. The worktree has no uncommitted changes. Otherwise the archive waits. Files that Git ignores do not count, so the removal deletes them.
3. The merged pull request has every commit of the local branch. Otherwise the archive keeps the worktree and branch.
4. No other saved session or open task needs the worktree. Otherwise the archive keeps the worktree and branch.

The archive then stops terminals and releases the agent, which takes time. So it remembers the last commit that condition 3 proved, as `provedHeadOid`, and checks again:

- Before it stops anything, it reads the worktree status again.
- The runner reads the status and the last commit just before it removes the worktree, and the last commit again before it deletes the branch.

A change stops the removal, and the archive waits with `worktree_changed`. The session stays open, its files and commits stay, and a later pass checks it again. A runner without `session.proved_removal.v1` cannot do the last checks, so the archive keeps the worktree and branch. The cleanup of a [Routine](architecture-overview.md#routines) uses the same removal. An archive that a user confirms does not use these checks.

An earlier removal can fail after Git drops the worktree, and its folder then stays. The archive deletes this folder only when it has no files and is in the managed worktree base. Otherwise it archives the session and keeps the folder and branch.

The provider gives the last commit of the pull request in `ProviderPullRequest.headOid`. The refresh that sees the merge already has it. A later pass reads it once for each host run, because it does not change after a merge. `mergedPullRequestHasBranch` in `packages/host/src/application/pull-requests/merged-pull-request-branch.ts` holds this rule for sessions and for merged tasks. The runner compares the commit with the local branch in `git.isBranchIncluded`. A local branch with fewer commits than the pull request passes the check. The check fails when the provider sends no commit, when Git never fetched the commit, when the link is of another provider, and when the runner does not have `git.branch_included.v1`.

## Restore

A restore never lets the pass archive a session again for a pull request that merged before the restore. Before the restore, an open or draft link reads its current state from the provider. When the link is then merged, the restore writes `pullRequestMergeAction: "keep"`. A failed read fails the restore with an error that tells the user to check Git provider access.

## Notifications

| Kind | Settings field | When | Default |
|---|---|---|---|
| `session.auto_archived` | `notifications.sessionAutoArchived` | The pass archived a session | In-app |
| `session.auto_archive_blocked` | `notifications.sessionAutoArchiveBlocked` | The archive or the worktree removal failed | Both |

**Session archived** opens the session in Archived sessions through the `archived_workspace_session` target. **Session not archived** names the session and the reason.

The pass keeps the failed sessions of each workspace in memory. Only a session that did not fail in the last pass sends **Session not archived**. A host restart clears the memory, so a repeated failure notifies once more.

## Clients

Clients check `session.pull_requests.v1` before they show the per-session choice and the setting rows. See [Remote host protocol](remote-host-protocol.md).
