# File actions

A file menu acts on one host file: open in the preferred editor, `Open with` another app, `Open with default app`, `Reveal in <file manager>`, `Download`, and three copy actions. Panel tabs also have bulk close actions, and web links have a link menu.

## Sub-features

- Chat file link chips (`[data-file-link-chip]`): a right-click opens the menu `Actions for <link>`.
- `Files` tab: a right-click on a tree row opens the file menu of that row.
- `Diffs` tab: a right-click on a row (`Toggle diff for <file>`) opens `View file`, the Git actions of the row, and the file menu.
- File tab header: `Open in <editor>` and `More file actions` open the same actions.
- Panel tab menu: `Keep open`, the file menu of a file tab, `Move to bottom panel`, `Close tab`, `Close other tabs`, `Close tabs to the right`, and `Close all tabs`.
- Bulk close asks one question, `Close tabs?`, when a tab has unsaved edits or a running command. `Cancel` closes no tab.
- Web links in Markdown: a right-click opens `Open link` with `Copy link`, `System browser`, and `OpenDucktor browser`.

## How to get to it (user POV)

1. Open a workspace session whose transcript names repository files, such as a codebase review.
2. Right-click a file chip in the transcript.
3. In the right panel, open `Files` or `Diffs` and right-click a row.
4. Open two files from `Files`, then right-click a file tab.

## Driving it with odt-verify

Open and read menus in the headless session. Use `agent-browser mouse` for a real right-click:

```sh
$V browser $R mouse move <x> <y>
$V browser $R mouse down right
$V browser $R mouse up right
```

The Files tree is in the shadow root of `file-tree-container`. Read row positions with `$V browser $R eval` on `document.querySelector('file-tree-container').shadowRoot`.

`$V browser $R download @<ref> <path>` clicks `Download` and saves the file. Compare it with the file in the working directory.

Drive bulk close and its question in a visible tab, such as `odt_browser_open` of OpenDucktor. See [Gotchas](#gotchas).

## End state that proves it

- Each menu lists the items above. The tree menu names the row under the pointer.
- `Copy full path` shows the toast `Path copied`. Headless Chrome refuses clipboard reads, so the toast is the proof.
- The downloaded file has the same bytes as the file on disk.
- `Close other tabs` with one unsaved tab shows `1 file has unsaved changes. Closing discards the edits.`. `Cancel` keeps every tab. `Close tabs` keeps only the tab of the menu, and the file on disk stays the same.

## Gotchas

- The headless session runs no `requestAnimationFrame`. A closed dialog then stays in the DOM, marks the page `inert`, and its overlay takes later clicks. Sonner also dismisses a toast on the next frame, so `Downloading <file>` stays. Use a visible tab for dialogs.
- The Visual Markdown editor can mark a file `unsaved changes` when it opens, without an edit. Do not click `Save file` in a seeded workspace.
- Do not click `Open in`, `Open with`, or `Reveal`: they open apps on the computer of the user.
