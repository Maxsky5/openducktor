// The sample data of the file tabs scene: a workspace session whose reply links two files, and the
// search dialog, whose placeholder the visitor changes by hand. Each code line writes the tone
// letter of its tokens, as codeTokens of FileView.tsx reads them.
import type { CodeEdit } from "../../replicas/studio/FileView";
import type { GitFile } from "../../replicas/studio/model";
import type { CallData } from "../../replicas/transcript/model";
import { bash, edit, readFile } from "../../sample/calls";
import type { Session } from "../../sample/sessions";

/** The file that the visitor opens and edits. */
export const DIALOG_PATH = "src/search/search-dialog.tsx";

/** The text that the visitor adds to the placeholder in line 11. */
export const EDIT: CodeEdit = { line: 11, text: " notes" };

/** The dialog after the edit. */
export const DIALOG_LINES: readonly string[] = [
  'k:import |p:{ |v:useNoteSearch |p:} |k:from |s:"./use-note-search"|p:;',
  'k:import |p:{ |v:SearchResults |p:} |k:from |s:"./search-results"|p:;',
  "",
  "t:type |t:SearchDialogProps |o:= |p:{ |f:onClose|p:: () |t:=> |t:void |p:};",
  "",
  "k:export |t:function |f:SearchDialog|p:({ |a:onClose |p:}: |t:SearchDialogProps|p:) {",
  "t:  const |p:{ |d:query|p:, |d:notes|p:, |d:search |p:} |o:= |f:useNoteSearch|p:();",
  "k:  return |p:(",
  'p:    <|g:dialog |n:aria-label|o:=|s:"Search" |n:onCancel|o:=|k:{|v:onClose|k:}|p:>',
  "p:      <|g:input",
  'n:        placeholder|o:=|s:"Search notes"',
  'n:        type|o:=|s:"search"',
  "n:        value|o:=|k:{|v:query|k:}",
  "n:        onChange|o:=|k:{|p:(|a:event|p:) |t:=> |f:search|p:(|v:event|p:.|v:target|p:.|v:value|p:)|k:}",
  "p:      />",
  "p:      <|t:SearchResults |n:notes|o:=|k:{|v:notes|k:} |n:onOpen|o:=|k:{|v:onClose|k:} |p:/>",
  "p:    </|g:dialog|p:>",
  "p:  );",
  "p:}",
];

/** The file of the toolbar, which the reply also links. */
export const TOOLBAR_PATH = "src/app/toolbar.tsx";

/** The workspace session, in its own worktree. */
export const TITLE = "Add search to the toolbar";
export const BRANCHES = { current: "odt/toolbar-search", target: "origin/main" } as const;
export const SESSION = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "medium",
  window: 200_000,
  used: 14.6,
} satisfies Session;

/** The changed files of the Diffs tab. */
export const CHANGES: readonly GitFile[] = [
  { path: TOOLBAR_PATH, type: "modified", add: 14, del: 1 },
  { path: "src/app/toolbar.test.tsx", type: "modified", add: 18, del: 0 },
  { path: DIALOG_PATH, type: "modified", add: 6, del: 2 },
];

/** The turn of the session. */
export const TURN = {
  time: "02:21:14 PM",
  message: "Add a button to the toolbar that opens search.",
  worked: "1m9s",
} as const;

export const CALLS: readonly CallData[] = [
  readFile("read", TOOLBAR_PATH, "6ms", "02:21:20 PM"),
  ...CHANGES.map(({ path, add, del }, index) =>
    edit(`edit-${index}`, path, { add, del }, "0.1s", `02:21:${41 + index * 7} PM`),
  ),
  bash("test", "bun test", "2.1s", "02:22:18 PM"),
];

/** The reply of the agent, with the link to the dialog before it and the other link in it. */
export const REPLY = {
  before: "opens from a new Search button. The button is in",
  after: "and shows on every page. All 21 tests pass.",
} as const;

/** The item of the menu that the pointer rests on at the end. */
export const LAST_ITEM = "copy-relative";
