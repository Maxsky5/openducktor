# Inline Git diff comments

## Ownership and Send

Task comments belong to the workspace and task, across roles and runtime sessions. Workspace comments belong to the workspace and saved workspace session record, including before runtime startup. Sessions that use the same directory have separate comments.

A new session draft owns comments under its draft ID, which becomes the ID of its session. The first message carries them. A comment that the user writes on a draft keeps the folder of its diff in `workingDirectory`. A comment without this field belongs to the current folder of its owner. The Git panel shows and validates only the comments of its folder, and the composer lists all pending comments. When the folder of a comment is not the folder of the session, the sent block names it in a `Folder:` line after `File:`. A new worktree does not exist when the user sends the first message, so each comment then names its folder.

`packages/contracts/src/review-comment-message.ts` writes and reads the block of the comments in a message. The clients use it to show a sent comment, and the host uses it for the session title. Runtime history keeps the block, so do not change its text.

The Git panel shares annotation actions for both owner kinds. Shared restored-file validation runs outside active tab content. The workspace tools owner also checks full reads that finish after the tools view closes. The composer uses `useChatPendingItems` to capture pending comment revisions and the Send callback before asynchronous preparation. New comments stay pending for the next Send. Submitted comments cannot be edited or removed until the send settles.

Known message acceptance clears the captured batch once. A rejected send restores valid comments in that batch. The normal composer draft store recovers the original text and attachments without the comment appendix, and keeps newer edits. A session that disappears during preparation rejects the send with an error. A later update or save failure cannot change known acceptance.

System slash commands with `source: "system"`, including `/compact`, pass to normal Send without a comment appendix. Their outcome does not reserve or clear comments. Comments stay pending for the next regular user message. The [send lifecycle](pending-item-storage.md#send-lifecycle) tells when a typed `/goal` is a system command. Runtime slash commands that send user messages still include pending comments.

## Local storage compatibility

The approved plan for `openduckto-c046l` permits the workspace-session namespace and record below. This change does not migrate task records or change SQLite or saved session fields.

| Owner | Storage key |
|---|---|
| Task, unchanged | `openducktor:git-diff-comments:v1:<encoded workspaceId>:<encoded taskId>` |
| Workspace session | `openducktor:git-diff-comments:workspace-session:v1:<encoded workspaceId>:<encoded sessionId>` |

Task v1 records keep `version`, `workspaceId`, `taskId`, `updatedAt`, and `comments`. Workspace-session v1 records use `workspaceSessionId` in place of `taskId`. Comments of a session draft can also have the optional `workingDirectory`. The shared codec selects the record schema from its key namespace and checks its identity. Matching task and session IDs cannot share a record. Older readers can still read task v1 records and ignore workspace-session records.

These records follow the [pending item storage rules](pending-item-storage.md): hydration, expiry, the size limit, owner warnings, and background cleanup.

The first successful available diff validates each restored scope against its full file list. Loading, failed reads, and unavailable comparisons do not remove comments. Neutral `HEAD` reads do not validate an unavailable target comparison.

If validation finds a missing file while its comment is being sent, the store keeps the comment locked until Send settles. On rejection, the store drops and saves only the missing revisions found by that validation. On acceptance, the store clears the batch once. Later comments stay pending, even when they use the same file path. This tracking stays in memory and does not change stored records.

Each scope keeps its read error until its own diff read succeeds. A successful read of the other scope cannot clear that error or remove restored comments.

## Related work

This feature uses the existing composer model and Send result contract. `openduckto-ln9zq` owns composer presentation, `openduckto-2lhhf` owns queued-send policy, and `openduckto-snssd` owns model preparation. This change also repairs the shared missing-session send branch described in `openduckto-9wt20`. It adds no queue, automatic retry, model policy, or dev-server behavior.
