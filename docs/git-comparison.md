# Session Git comparison

## Choose a comparison branch

Use the Target branch editor in the Git panel to choose a local or remote-tracking branch. This changes comparison diffs, comparison counts, file-tree markers, and the Rebase destination. It does not change checkout, branch tracking, the repository default, or the upstream used by Pull and Push.

Task and workspace sessions use the same Git panel. The header has two rows. The first row shows the current branch, an arrow, the target branch, and the ahead and behind counts against the target. The branch names have no chip surface. The target name keeps its full width up to 45% of the row, and the current branch name shortens first. Each name keeps its full value in its title and its role in an accessible label. The second row shows the icon buttons Refresh, Rebase, Pull, and Push, and the Detect PR button at its right end. Each icon button keeps its tooltip and its count badge.

A click on the target chip opens searchable branch choices. In repository-root sessions, a click on the current-branch chip opens checkout choices. Worktree checkout rules stay the same. Help, loading, errors, and retry actions appear only in the target choices.

## Panel views

The panel has three tabs: Uncommitted changes, Branch changes, and History. A new Git context opens on Uncommitted changes. The tab row has content-width tabs and scrolls sideways in a narrow panel. Tab changes keep the commit draft, the file search, the open directories, and the open diffs of the same Git context. Every tab stays selectable. A click shows its tab at once, and a comparison that loads or fails does not change the selected tab. Branch changes shows the loading or failure state in its view and loads when its comparison is ready.

Uncommitted changes shows Unstaged and Staged groups, and a Conflicts group when Git has unresolved paths. Unstaged compares the index with the working files and includes ordinary untracked files. An untracked symbolic link shows the path that it holds. An untracked nested repository shows as one entry without a diff: Stage records its current commit, and Discard reports that Git does not delete it. Staged compares `HEAD` with the index. A partly staged file shows in both groups. Each file and each text chunk can be staged, unstaged, or discarded. Local diffs show the raw Git hunks without text conversion or external diff drivers, so each shown chunk is the chunk that Git applies. A chunk action changes only the text of that chunk. If the chunk text or its lines changed after review, the action changes nothing and asks for Refresh. A submodule change has no chunk actions, and Discard refuses it, because Discard cannot change the commit that the submodule has checked out. Stage and Unstage change the whole submodule entry. A file-mode change moves only with a file action. Discard needs a confirmation. A pointer over a file row, or keyboard focus in it, shows the Discard, Stage or Unstage, and More actions buttons beside the line counts. A right-click on a file, or its More actions button, opens the file menu. View file in the menu opens the file in a file tab of the right panel, as the Files tab does. A deleted file has no View file item. Unstaged and Staged share the list height in two halves. Drag the handle between them, or focus it and use the Up and Down arrow keys, to change the split. A double-click on the handle restores the halves. A click anywhere on a group header opens or closes the group. A closed group keeps only its header, and the other group uses the space. The file count shows only while a search is active, as matches and total, for example `1/3`.

Stage, Unstage, and Discard run one at a time in a queue. A click during another change waits in the queue and does not fail. Stage and Unstage of a file or a group move the rows at once. Git returns the local changes after each write, and the panel shows them without another read. The next change uses the snapshots of that result. A failed change shows its error, reads the actual state again, and ends the changes that wait behind it. Chunk changes and Discard show their result when Git returns it. A Refresh or another read does not disable Stage, Unstage, or Discard. Chunk actions stay off while a change runs, because a change can move the chunks of a file. If the diff of a file changed after a chunk click, the chunk change stops and asks the user to review the chunk again.

The commit composer shows only in Uncommitted changes. It is one input group: the message field and an icon-only Commit button share one border and one height. Enter or the Commit button makes a commit from the staged content only. Cmd+Enter on macOS, or Ctrl+Enter on Windows and Linux, stages every change, then commits it. The field placeholder shows this shortcut. A disabled Commit button tells the reason in its tooltip. While a commit runs, the button shows a spinner, and a status message announces which commit runs. The draft stays in app memory for each Git context until Git confirms the commit.

History shows the commits of the current branch and the target that the other branch does not have. The shared base ends the graph. Older shared history stays out, and the graph marks edges that continue past the shared base. Rows show the commits of both branches together, sorted by author date with the newest first, and a parent always shows below its children. History reads the newest commit of the branch that the panel shows, so a commit after the panel read the branch does not fail it. A read for another branch fails, and Retry reads the branch of the directory again before it reads History. Later pages keep the branch tips of the first page. The list mounts only the rows that it shows, so a long History stays fast. A header names the columns: Branch / Tag, Graph, Commit message, Author, Date, and SHA. A right-click on the header or its columns button opens the column choices. The commit message always shows, and Author and SHA start hidden. A title drags to a new place, and Alt with an arrow key moves the focused column. The choice stays on the device. The Branch / Tag column, left of the graph, shows every branch and tag of a commit. A local branch and its remote branches share one entry. The checked-out branch comes first, then the comparison target, then other branches, then tags. The first entry shows its name in the lane color, a line ties it to its node, and the other entries stack as small icons. A hover lists every entry with its full names. Each row is one line. Each branch tip starts a new lane right of the lanes above it, so the current branch never continues the column of commits that the target merged. Each line leaves its commit from below and keeps its lane down to the row of the parent, where it turns into the parent. Only a merge joins its commit from the side. A node with the author photo marks a commit, and a small dot marks a merge. GitHub no-reply emails use the GitHub avatar. Other emails use Gravatar, which gets only the SHA-256 of the email. An author without a photo shows initials. A line keeps its color when new commits move the lanes. The current branch and the target main line use the first color of their side, and a merged branch takes its color from its commit ID. Branch commits use cool lane colors. Missing target commits use warm lane colors and a faded photo. A band in the lane color runs from the node to the commit text, and lines turn into other lanes with round corners. The row shows the subject, the body as one muted line, and a short age such as `3h`. A click on a row opens the commit details: author, relative and exact date, full message, branches and tags, branch side, and commit ID with a copy button. A scroll of the list closes the details. The graph uses at most 40% of the row width. A wider graph scrolls sideways, and all rows move together. A new commit of the same branch keeps the shown graph while its graph loads. Then the rows of older commits slide to their new place, and new commits fade in. A commit that a read removes, such as after a reset, fades out first, and then the other rows close the gap. If its details card is open, the card closes, and it does not open again when the commit comes back. During a rebase, Git detaches HEAD. History then also shows the branch that the rebase rewrites, with its old commits, beside the replayed commits on HEAD and the target, as a Git tree does. The graph updates in place when the rebase starts, continues, and ends. While the panel reads the branch or checks the same target again, such as after a commit, History keeps the shown graph. Its loader shows only while it has no graph to show. A pending check of another target shows the loader, not the old graph. Another branch, target, or directory starts without rows.

| Session context | Initial comparison | Choice owner |
| --- | --- | --- |
| Workspace repository root | Saved session target or repository default | The workspace session |
| Workspace worktree | Saved session target or repository default | The workspace session |
| Task worktree | Saved task target or repository default | The task |
| Task repository root | Current branch upstream | No comparison editor |

During a rebase, the current branch upstream is the upstream of the branch that the rebase rewrites. Another detached HEAD has no upstream, so its comparison is unavailable.

## Repository default target branch

Each workspace saves one default target branch. Tasks and sessions without their own target use it.

When OpenDucktor creates a workspace, it reads the default branch of the repository from local Git data. It does not contact a remote.

- If the repository has a remote named `origin`, the default is the branch that `refs/remotes/origin/HEAD` names, for example `origin/master`.
- If the repository has only one remote with another name, that remote is used in the same way.
- If the repository has no remote, the default is the local branch that `HEAD` names, for example `master`.

The Workspace details step shows the result in the Default target branch field. The user can choose another branch there.

Git cannot always tell the default branch. Examples are a remote without `HEAD`, several remotes and no `origin`, a detached `HEAD`, and a branch without commits. Then the field shows the reason and stays empty. The user must choose a branch before creation continues. OpenDucktor never uses `main` in place of a missing default.

To let Git find the default branch of a remote, run `git remote set-head origin --auto` in the repository.

After creation, change the value in Settings > Repositories > Configuration > Default target branch.

Existing workspaces keep their saved default target branch. A settings file from an earlier version without this value reads it as `origin/main`, as that version did.

## Workspace session target

The draft page of a new workspace session has one Target branch control. It preselects the repository default target branch and marks it in the list. Only Current checkout offers Tracked upstream. A change to New worktree or Existing worktree replaces a Tracked upstream choice with the repository default.

The session saves its target in its record on the host. Every client of the host shows the same target. The target stays after an app reload, a host restart, an archive, and a restore. A later change of the repository default does not change a saved target.

A New branch worktree starts its branch from the target branch, as a task build does. A remote target also sets the branch upstream. An Existing branch worktree uses the target only for comparison. If the target is unavailable, creation fails and leaves no worktree or branch.

An Existing worktree session uses a registered worktree of the repository as it is. The target is only for comparison, and a target change never switches the checkout of that worktree.

An imported session saves the repository default target at import time. A session from before this field has no saved target and follows the current repository default. A worktree session cannot use a Tracked upstream default. An imported worktree session then saves no target, and its Git panel asks the user to choose a target branch.

A pick in the Git panel saves the new target to the session. A failed save keeps the previous target and shows the reason.

A restore of a removed worktree recreates the branch from the session target. The Archived sessions dialog shows that target for each session with a removed worktree, and the arrow beside **Restore** restores the session from another branch. That pick saves the branch as the session target. This is the only change that an archived session accepts. If the target branch is unavailable, or the session has no usable target, restore fails and the session stays archived.

Task target choices continue to use the saved task record. Sessions for the same task share its saved target.

## Comparison failures

The panel keeps the selected target visible when its comparison fails. Target diffs, counts, markers, and Rebase stay unavailable until the selected comparison succeeds. Use Refresh to fetch the selected remote and retry, or choose an available branch. A branch-list error has a separate Retry branches control.

Uncommitted reads and change snapshots use `HEAD` and the index. File browsing, staging, Commit, and conflict recovery remain available when their own prerequisites hold. Pull and Push use actual branch tracking, even when the comparison branch differs.

A new task worktree can have upstream settings before its remote branch exists. A missing remote-tracking ref produces the untracked status, which permits the existing Push action to create the remote branch. Push shows the count of commits that no remote has, because its first push sends them. Comparison with another available branch remains usable. Other Git read errors remain visible.

If a task has no saved target and repository settings fail to load, the panel shows the settings error. Refresh retries that read. A saved task target remains usable when settings cannot load.

## Refresh

Every refresh reads the branch first and follows a branch that its own read finds. Focus and visibility refreshes fetch the selected target's remote when its five-minute fetch limit permits. Manual Refresh always attempts the fetch. Soft refresh reads local Git data without fetching. Concurrent refreshes for the same repository, directory, target, and checkout share a pending fetch.

Manual Refresh shows its pending state before any Git work starts. More clicks join the pending refresh. A Refresh that starts before the checkout is known belongs to the first checkout that the panel shows. Each session, target choice, and checkout keeps its own Refresh: a return shows its running Refresh, and a click joins it. A checkout from another place shows the new branch without the old Refresh state or failure. A branch that Refresh itself finds takes that Refresh. A new target choice starts its own Refresh, and a failure of the previous choice does not show for it. Loaded default settings keep the default choice, so that Refresh continues. The local changes read starts with the fetch, so a slow fetch does not delay it. Local changes also hold the upstream counts, so a manual Refresh reads them again after the fetch, and that read gives the result. Without a fetch, a failure of the first read stays, and the refresh reports it after the other steps end. If Refresh finds a new branch or loads missing settings, it continues with the new comparison, and it stays pending until that work ends. Its result includes a failure of that work. If another session or target opens before that work starts, the work ends without a read, because that view has its own refresh. Branch changes and History read again after the fetch ends. The file views read again after the Git steps, also when a Git step fails, because local files can change without the remote. They show their own state. A failed manual refresh keeps the last loaded changes and shows the failure. A failed read of local changes, Branch changes, or a shown History fails the manual refresh and the refresh after a Git action. A confirmed commit, change, push, pull, or rebase stays a success, and its message tells the user that the panel could not update. A background refresh leaves each read failure to the view that shows it. After a failed target check or fetch, the Git reads run one time and no read repeats.

A later manual refresh replaces the failure of a manual refresh. A focus refresh removes it when its branch read, fetch, and target check pass. A focus refresh does not fetch again during the fetch cooldown. After a failed fetch, the next focus refresh fetches at once and forces the fetch, so the host cannot skip the remote. A failed read stays in its own view and does not keep the failure of the manual refresh. A soft refresh does not fetch, so it keeps the failure.

The Git reads of one refresh send one refresh ID. The host checks a worktree directory once for that ID: it reads the repository and the directory with one `git rev-parse` each, in parallel, and the worktree list once. The branch, comparison, Branch changes, local changes, file tree, and file reads of that refresh share the result. A new refresh checks again. A workspace session file save checks the directory again, because it must check it at write time.

When an agent of an open workspace ends a turn, the Git data of its working directory reads again: at once when a panel shows it, and otherwise when a panel shows it next. A refresh that a hidden panel or another context stops leaves the Git data of its context stale, so a return to it reads again. A focus, soft, or action refresh reads both diff scopes and the shown History again. It ends when its view moves to another session or closes, also when the user returns. The returned view reads again by itself. A completed Git change keeps its original directory, and a late refresh error cannot appear in another session.

## Remote fetch

The runner of the checkout runs one fetch at a time for each remote of a repository, and the Git panel, merge detection, worktree starts, and [automatic branch updates](#automatic-branch-updates) share it. Merge detection on the server fetches through the `git.fetchRemoteShared` runner operation. A fetch updates the configured branches of the remote and prunes deleted branches. A request during a fetch waits for it. A request without `force` skips a remote that a fetch of the last five minutes updated. Manual Refresh and Check again force the fetch. The fetch never asks for credentials and fails after 60 seconds. A direct merge fetches only its target branch into the tracking ref, because the configured refspecs can also overwrite local branches.

## Automatic branch updates

A workspace can keep its default target branch current in the checkout of each runner. The option `branchAutoUpdate` is off by default.

`BranchAutoUpdateService` in `packages/host/src/application/git/branch-auto-update-service.ts` runs on the server. It keeps one loop for each open workspace with the option and each online runner with its checkout. A loop starts an update at once, then waits for the interval after each result. `branch_auto_update_run` ends this wait and replies after the update, for **Try again** in the clients. The server calculates the loops again at startup, after each settings save, and after each change of the runner list. Each update reads the option, the interval, and the target of that checkout again. So a change that another process saved applies at the next update.

The runner does one update in the `git.updateTargetBranch` operation, in `packages/host/src/application/runner-steps/git/target-branch-update.ts`:

1. It checks that the saved folder is the root of a repository, because Git also answers from a parent repository. Then it finds the local branch and its remote branch. A remote target moves the local branch of the same name. A local target follows its upstream. Without a remote branch, the update ends before the fetch.
2. It fetches the remote branch through the [shared fetch](#remote-fetch), always with a new fetch. After a failed fetch, the branch does not move. When the remote branch is gone, the result asks for another target.
3. It compares the local branch with the fetched commit. Without a commit to receive, the result is `up_to_date`, also with local work.
4. It reads the cases that hold the update, in this order: a Git operation in progress, another branch, a detached HEAD, local commits, local changes, and an ignored file that the update would overwrite. These reads change no file and no index.
5. It runs `git merge --ff-only --no-squash --no-autostash --no-overwrite-ignore` on the fetched commit. Repository hooks run. Submodules do not update. When the new commit changes the commit of a submodule, the submodule then counts as a local change and holds the next updates until `git submodule update` runs.
6. It reads the branch again. When the branch does not contain the fetched commit, the result is `failed`, for example after a switch to another branch during the update.

The runner updates a checkout one time at once. Processes that share a config directory use the same operation guard, and a second process gives `not_updated`. A cancel stops an update until the merge starts. The merge then always ends, because a stop could leave a partial checkout. At shutdown, the runner stops its fetches, then waits for a merge for at most 30 seconds.

A `post-merge` hook that never ends stops the updates of its checkout until a restart. The old check time stays visible.

Each result has the outcome `up_to_date`, `updated`, `not_updated`, or `failed`. The last two carry a `message` with the cause and the action, which a client shows without a change. A `failed` result can also carry the text of Git in `details`. The server keeps the last result of each online runner in memory, with `null` while the first update runs, and publishes all results of the workspace on `openducktor://branch-auto-update-updated`. A new `updated` result refreshes the Git data, the files, and the previews of that checkout in each client.

## Panel integration

The comparison check, refresh path, and read projection live in `packages/frontend-core/src/git`, so the desktop and mobile clients share them:

- `reads/use-git-panel-reads.ts` observes local changes and Branch changes with TanStack Query.
- `refresh/git-refresh-coordinator.ts` is plain TypeScript. It runs the refresh steps in order and keeps the manual Refresh state of each context.
- `refresh/use-git-refresh.ts` gives each render's view to the coordinator. It starts a `scheduled` refresh each time the `AppVisibility` port reports a return to the app.
- `session-comparison-view.ts` builds the panel data from the reads and the checked comparison.
- `task/use-task-git-panel.ts` and `workspace-session/use-workspace-session-git-panel.ts` connect these parts for a task and for a workspace session.

The comparison branch control stays in `packages/frontend/src/features/agent-studio-git/use-session-comparison-control.ts`.

Scope adapters own task persistence and workspace app memory. Keep Git action ownership mounted across tab and panel closure so a pending command retains its original directory, target, and operation lock. The dynamic-tabs task `openduckto-k0u1t` owns tab names and layout changes.

Each read uses the query keys of its directory, checkout, and comparison. The checkout part is the branch name, or one value for any detached HEAD. A commit or a rebase step keeps the keys, so the panel keeps showing its data while the reads run again, and each part changes in place when its new result arrives. Another branch gets reads of its own. A refresh step uses the keys of the render that made it, so a late result cannot enter another view. A context change cancels the unfinished reads of the old context. A closed panel keeps its reads, so a late result still validates restored comments.
