---
status: accepted
date: 2027-01-01
---

# Run sessions without a repository in No project

## Context

A Workspace Session needed a workspace with a Git checkout. A user could not start an agent for a question, a research subject, or a small test that belongs to no repository.

Session keys, message queues, side chats, and session links contain a workspace ID, a runner ID, and a working directory. They contain no repository path.

## Decision

- **Workspace:** each server has at most one workspace with the reserved ID `openducktor-no-project`. The first use creates it. It has no checkout and no task board. A user cannot rename, close, or remove it.
- **Rule:** each layer calls `isNoProjectWorkspace`. An empty `checkouts` list does not identify No project, because a repository workspace can also have no checkout.
- **Folder:** each new session gets its own folder in `<config-root>/session-folders` on its runner. The execution target `session_folder` names it. The folder name comes from the session ID and never changes.
- **Runner access:** each registered runner can run No project sessions. The server derives this access and saves no binding.
- **Repository refusal:** a runner creates no session folder when its data folder is in a Git repository. An agent would otherwise read and change that repository. OpenDucktor tries no other location.
- **No repository workspace:** the runner refuses a repository checkout, a worktree folder, or a worktree of a repository session inside its session folders. The deletion of a session folder would otherwise delete files of another workspace. Git still works in a No project terminal.
- **Deletion:** OpenDucktor deletes a session folder only after the user selects this option in the archive dialog, or after a completed move. A folder that another active session uses stays. A failed start removes only an empty folder.
- **First message:** during a launch, the clients see the runtime session only after the runtime took the first message. When the runtime did not take it, the host releases the runtime session and the saved session is unstarted again, because a runtime can refuse to reopen a session without a message. A retry starts a new runtime session in the same folder path. The clients see that session before its message, and the host keeps it when the runtime refuses the message again.
- **First use:** the workspace and its first session save in one transaction, so a failed launch does not leave an empty workspace.
- **Move:** the runners copy all files of the folder as one tar stream, because there is no Git state to send.

## Options we rejected

- A hidden `git init` in each folder. The interface would show branches and diffs that have no use.
- One shared folder for all sessions. Sessions would change the files of each other.
- A `kind` column on workspaces. It adds a storage change, and a draft before the first use would have no workspace ID.
- A workspace with a false checkout. The Git checks of sessions, files, and processes would fail.

## Consequences

- Work that runs Git must get a repository path through `requireCheckout` or `requireRepoPath`. Both refuse No project.
- A client needs `workspace.no_project.v1`, and a runner needs `session.folders.v1`. See [the remote host protocol](../remote-host-protocol.md#no-project).
- The files of a session folder exist only on its runner. Git cannot restore them.
- A move copies ignored files, unlike the move of a worktree in [ADR 0015](0015-split-the-host-into-a-server-and-runners.md#task-transfer).
