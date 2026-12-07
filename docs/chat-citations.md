# Chat citations

A user can comment on a passage of an agent message or a task artifact, such as the plan. The next regular message carries the quote and the comment. The sent message shows each comment and can open its passage in its source.

Passage comments, Git diff comments, and browser annotations share one feedback UX. Each one is a comment on a target, and shows as a chip in the composer and in the sent message.

## Sources

The chat can cite two kinds of sources. Each source has an ID that stays the same live and after a history reload.

| Source | ID | Text |
|---|---|---|
| Reply | Runtime message ID and the index of the row among the reply rows of that message | The rendered reply |
| Artifact | Task ID, artifact ID, artifact code, and name | A workflow document, or a free artifact in Markdown or plain text |

The chat does not show the text of a spec, plan, or QA report. A Set Spec, Set Plan, or QA row has an Open button that shows the artifact in the Artifacts tab, where the user cites it. A Codex `plan` item is not citable.

A workflow document has the artifact ID `workflow:<taskId>:<code>`. HTML and image artifacts are not citable.

- Desktop and web cite an artifact from the Artifacts tab next to the task chat.
- Mobile cites a task document or artifact only from a screen that a session opened. The route param `citeTo` holds the owner key of that chat, and Cite adds the passage to its next message.

The citation text of a source is the visible text of its rendered Markdown, without UI chrome such as copy buttons, icons, and code language labels. Math counts as its TeX source, and an image adds no text. A Mermaid diagram adds no text, also when it shows an error, so a selection can pass across a diagram but cannot cite text in it. An HTML tag adds no text, but the text around it counts. An HTML block adds no text, because desktop does not show it. A footnote reference number adds no text. A file link counts as its Markdown label, also when desktop shows a shorter file name. A selection takes or leaves a formula whole. Desktop and mobile must give the same text, apart from whitespace, so a citation from one client opens on the other. The cases in `packages/frontend-core/src/test-support/citation-text-cases.ts` check this rule on both clients. A selector holds the quote and its occurrence number: the count of earlier matches of the quote in the citation text. Matching ignores whitespace. `packages/frontend-core/src/citations/chat-citations.ts` holds these rules, and `compact-text.ts` next to it holds the whitespace rule.

### Markdown excerpt

Each citation keeps the Markdown of its passage, so the quote shows with its formatting everywhere. `citeMarkdownPassage` in `packages/frontend-core/src/citations/markdown-citations.ts` cuts the excerpt from the source Markdown:

1. Parse the source with `mdast-util-from-markdown`, with GFM and math.
2. Resolve the selector in the citation text of the tree.
3. Cut the tree to the passage. The cut keeps the block structure, whole formulas, whole inline code, whole code lines, the start numbers of ordered lists, and the columns of a table. A reference link becomes a plain link. A cited footnote becomes its content, because the excerpt has no footnote references.
4. Write the cut tree back with `mdast-util-to-markdown`.

The selector grows to the cut, so its quote is the citation text of the excerpt. A plain-text artifact gives its cited text in a `text` fence. `citePlainTextPassage` makes the fence longer than any backtick run in the passage.

## Pending citations

`ClientConnection.drafts.citations` holds the pending citations of each chat. The owner is the chat draft identity of the composer: a runtime session, or a Workspace Session record. A new-session draft has no transcript, so it has no owner. Only the comment of a citation can change. A submitting citation is read-only until its send settles.

Citations follow the [pending item storage rules](pending-item-storage.md).

| Owner | Storage key |
|---|---|
| Runtime session | `openducktor:chat-citations:v1:<encoded workspaceId>:<agentSessionIdentityKey>` |
| Workspace Session | `openducktor:chat-citations:workspace-session:v1:<encoded workspaceId>:<encoded workspaceSessionId>` |

A record has `version`, `workspaceId`, `updatedAt`, `citations`, and one of `session` or `workspaceSessionId`. Each citation has `id`, `source`, `selector`, `markdown`, `comment`, and `createdAt`.

## Feedback UX

The user selects a passage and chooses **Comment**. On desktop and web, a comment box opens at the selection. On mobile, the Cite sheet has a comment field under the passage. The comment can be empty.

The composer card starts with one row of chips for the feedback that the next message carries: passage comments, diff comments, and browser annotations. Each chip has a dot for its kind, its target, and the start of its comment. A click opens the details of the item in one comment card: the quote, the code lines, or the element, then the comment, read-only, with Edit and Remove. Edit shows the text field with Cancel on the left and Save on the right. Desktop shows the card in a popover, and mobile in a sheet. The diff panel shows its pending comments in the same card. Desktop folds the chips after 4 into `+N`. The mobile row scrolls sideways.

| Kind | Target label | Dot |
|---|---|---|
| Passage of an agent message | `Agent message` | Quote accent |
| Passage of an artifact | Artifact name | Quote accent |
| Diff comment | `file:lines` | Amber |
| Browser annotation | `page #n` | Sky |

A passage with a pending comment keeps a soft mark in its source. Desktop and web also show a pin in the gutter before the first line of the passage. A click on the pin or on the marked text opens the comment. On mobile, the agent message shows a "Your comment" chip under the text.

The sent message starts with the same chips, read-only. frontend-core reads the review comments back from the `## Git Diff Comments` text that `formatReviewCommentsBlock` writes, so diff comments no longer show as raw Markdown.

## Message block

On Send, `useChatPendingItems` appends one block after the user text and the diff comments. Browser annotations come after it. Runtime history keeps the block, so version 1 is a durable format. A later format needs a new version, and the version 1 reader stays.

```text
<cited_passages version="1">
Lines that start with "> " quote Markdown from this conversation or its task artifacts. Lines that start with "| " are the user's comment on that quote.

<passage from="reply">
ref: {"messageId":"msg_01","textIndex":0,"occurrence":0}
> Run the **migration** first.
| Why does this step run twice?
</passage>
<passage from="artifact">
ref: {"taskId":"task-1","artifactId":"workflow:task-1:spec","code":"spec","name":"Specification","occurrence":0}
> - Removing a citation removes it from the message.
</passage>
</cited_passages>
```

- Each content line has a prefix: `> ` for the Markdown excerpt and `| ` for the comment. An empty line has the prefix only.
- The reader takes the selector quote from the citation text of the excerpt.
- Structure lines never start with these prefixes, so content cannot end the block. The format needs no escapes.
- A message has at most one block. The reader accepts only a complete, well-formed block. Any other text shows as plain text.
- `readSentMessageBlocks` in `packages/frontend-core/src/sessions/messages/sent-message-blocks.ts` owns the order of the blocks. It finds the citations block first. The diff comments block must end where the citations block starts.
- `buildUserMessageContent` splits the blocks off the text and returns the citations and the diff comments. Summaries leave the blocks out.
- `readQueuedMessage` removes the workflow editor context and the citations block from a queued message.

## Open a citation

Show in source finds the source row by its ID and jumps to the row. When the source root is ready, the client resolves the selector and marks the occurrence. Desktop and web mark it with the CSS Custom Highlight API and open the comment at the pin of the passage. Mobile shows the comment as a chip under the agent message.

Mobile marks native text with a wash and scrolls the line where the passage starts into view, clear of the floating jump buttons. Each open reports the line again, also for a passage that the user opened before. A block that the isolated page draws, such as prose with math, gets its part of the passage as a range of the block citation text without math. The page lines that text up with the text that it draws, so text that only one renderer has, such as an image label or a footnote number, cannot move the passage. The page marks the passage and reports the place of its first line. When the page cannot line up the passage, the transcript shows that the original passage is unavailable.

An artifact citation opens its artifact instead.

- Desktop and web show the artifact in the Artifacts tab and mark the passage when its preview is ready.
- Mobile opens the Documents screen for a workflow document, or the artifact screen for a free artifact. The route param `mark` holds the selector. The screen marks the passage and scrolls to it.

The client shows a notice that the original passage is unavailable in these cases. The sent citation stays readable in each case.

- No row has the source ID, for example after a fork or a runtime handoff.
- The chat cannot show the artifact, or the task no longer has it.
- The source text does not have the selected occurrence.
