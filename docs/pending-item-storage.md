# Pending item storage

Git diff comments and chat citations are pending send items. They live outside the composer draft until the next regular message carries them. Both stores save their items on the device with the same rules. `packages/frontend-core/src/drafts/owner-record-storage.ts` holds the codec, and `owner-record-persistence.ts` holds the save schedule.

## Records

- Each owner has one record under its own storage key.
- The key namespace selects the record schema. The identity fields of the record must give back its key, so a record cannot move to another owner.
- A record expires seven days after its `updatedAt` value.
- A record has a 131,072-byte payload limit.
- Invalid, future-dated, expired, mismatched, and oversized records cannot become sendable items. A read removes them.
- A save with no items removes the record.

## Saving

- A change saves after the owner is quiet for one second, and at most two seconds after the first change.
- The client saves all owners when the app hides, when the host connection changes, and when the connection is disposed.
- A save that is too large or that fails sets a warning for its owner only. The items stay in memory, and the Send button shows the warning.
- Each owner hydrates its exact key once. Hydration keeps newer in-memory items.

## Cleanup

After the first successful owner read, background cleanup checks the namespaces of that store once. Its first scheduled step captures the key names without yielding, so a deletion between steps cannot shift the scan past a record. Later steps check at most 32 records each and use the same codec to drop invalid, expired, and oversized payloads. Cleanup checks the current time for each record, so a save during the pass stays valid. It keeps valid records and in-memory items. A cleanup failure stops the pass and reports the error without a change to owner warnings and without a retry.

## Send lifecycle

`usePendingSendComposer` in `packages/frontend-core/src/sessions/composer/use-pending-send-composer.ts` adds the pending items to the next regular message. Each store connects to it through a `PendingSendSource` adapter. `packages/frontend-core/src/drafts/pending-send-batch.ts` locks the pending revisions of a send under one submission ID. Known message acceptance removes them once. Every other result restores them. Items that the user adds during the send stay pending for the next message. A system slash command, such as `/compact`, does not carry pending items. When the session runtime has goals, `useAgentChatComposerSubmit` turns a typed or pasted `/goal` into the command before the items join the text. Without goals, it is regular text and carries the items.

## Related documents

- [Inline Git diff comments](inline-git-diff-comments.md) defines the comment owners, keys, and diff validation.
- [Chat citations](chat-citations.md) defines the citation owners, keys, and message block.
