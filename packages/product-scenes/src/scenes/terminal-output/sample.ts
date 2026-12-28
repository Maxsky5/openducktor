// The sample data of the terminal output scene: the output of the Test action, whose last test
// fails, the rows that the visitor sends, and the turns of the session. The output is fictional, in
// the format and the colors of bun test in a terminal.
import type { OutputLine } from "../../replicas/studio/TerminalOutput";
import type { Excerpt } from "../../replicas/transcript/ExcerptChip";
import type { CallData } from "../../replicas/transcript/model";
import { bash, catFile, edit } from "../../sample/calls";
import type { Session } from "../../sample/sessions";
import { BUILDER_SESSION, TEST_PATH } from "../../sample/studio";
import { PROMPT, TERMINAL_ACTIONS } from "../../sample/terminal";
import { WORKTREE_PATH } from "../../sample/worktree";

/** The name of the terminal: the name of the action that opened it. */
export const TERMINAL = TERMINAL_ACTIONS.test.name;

const DIALOG_PATH = "src/search/search-dialog.tsx";

/** The Builder session of the task after the turn that fixes the test. */
export const SESSION = { ...BUILDER_SESSION, used: 31.2 } satisfies Session;
/** The context that the session uses before the turn, in percent. */
export const USED_BEFORE = BUILDER_SESSION.used;

const plain = (text: string): OutputLine => [{ text }];

const test = (mark: "✓" | "✗", name: string, time: string): OutputLine => [
  { text: mark, tones: [mark === "✓" ? "green" : "red"] },
  { text: " search shortcut" },
  { text: " >", tones: ["dim"] },
  { text: ` ${name}`, tones: ["bold"] },
  { text: ` [${time}]`, tones: ["dim"] },
];

const press = (number: number, key: string): OutputLine => [
  { text: `${number} |`, tones: ["bold"] },
  { text: "     press(" },
  { text: `"${key}"`, tones: ["green"] },
  { text: ")" },
  { text: ";", tones: ["dim"] },
];

/** The lines of the terminal, from the first row of its scrollback. */
export const OUTPUT: readonly OutputLine[] = [
  plain(`${PROMPT}bun install`),
  [
    { text: "bun install ", tones: ["bold"] },
    { text: "v1.3.4 (5eb2145b)", tones: ["dim"] },
  ],
  [],
  [
    { text: "Checked " },
    { text: "214", tones: ["green"] },
    { text: " installs across 236 packages " },
    { text: "(no changes) [38.00ms]", tones: ["dim"] },
  ],
  plain(`${PROMPT}bun test`),
  [
    { text: "bun test ", tones: ["bold"] },
    { text: "v1.3.4 (5eb2145b)", tones: ["dim"] },
  ],
  [],
  plain(`${TEST_PATH}:`),
  test("✓", "opens search with Cmd+K", "1.42ms"),
  test("✓", "ignores Cmd+Shift+K", "0.24ms"),
  test("✓", "ignores Cmd+K in a text field", "0.31ms"),
  test("✓", "ignores Cmd+K in the note editor", "0.29ms"),
  press(46, "Meta+K"),
  press(47, "Escape"),
  [
    { text: "48 |", tones: ["bold"] },
    { text: "     expect(searchIsOpen())" },
    { text: ".toBe", tones: ["bold"] },
    { text: "(" },
    { text: "false", tones: ["yellow"] },
    { text: ")" },
    { text: ";", tones: ["dim"] },
  ],
  [{ text: " ".repeat(32) }, { text: "^", tones: ["red", "bold"] }],
  [
    { text: "error", tones: ["red"] },
    { text: ": expect(", tones: ["dim"] },
    { text: "received", tones: ["red"] },
    { text: ").", tones: ["dim"] },
    { text: "toBe" },
    { text: "(", tones: ["dim"] },
    { text: "expected", tones: ["green"] },
    { text: ")", tones: ["dim"] },
  ],
  [],
  [{ text: "Expected: " }, { text: "false", tones: ["green"] }],
  [{ text: "Received: " }, { text: "true", tones: ["red"] }],
  [],
  [
    { text: "      at <anonymous> (", tones: ["dim"] },
    { text: `${WORKTREE_PATH}/`, tones: ["cyan", "dim"] },
    { text: TEST_PATH, tones: ["cyan"] },
    { text: ":", tones: ["dim"] },
    { text: "48", tones: ["yellow"] },
    { text: ":", tones: ["dim"] },
    { text: "28", tones: ["yellow", "dim"] },
    { text: ")", tones: ["dim"] },
  ],
  test("✗", "closes search with Escape", "0.56ms"),
  [],
  [{ text: " 4 pass", tones: ["green"] }],
  [{ text: " 1 fail", tones: ["red"] }],
  plain(" 7 expect() calls"),
  [{ text: "Ran 5 tests across 1 file. " }, { text: "[96.00ms]", tones: ["dim"] }],
];

/** The rows of the output by part: the passed tests, the failed test, and the summary. */
export const ROWS = { passed: 12, failed: 23, all: OUTPUT.length } as const;

/** The rows that the visitor selects: the error of the failed test. */
export const EXCERPT: Excerpt = { terminal: TERMINAL, first: 17, last: ROWS.failed };

/** The turn before the test run. */
export const FIRST_TURN = {
  time: "10:02:11 AM",
  message: "Close search when a note opens.",
  worked: "38s",
  reply: "Search now closes when you open a note from the results.",
} as const;

export const FIRST_CALLS: readonly CallData[] = [
  catFile("first-read", DIALOG_PATH, "7ms", "10:02:19 AM"),
  edit("first-edit", DIALOG_PATH, { add: 4, del: 2 }, "0.1s", "10:02:41 AM"),
];

/** The message that the visitor sends with the excerpt, and the turn that fixes the test. */
export const FIX_TURN = {
  time: "10:05:47 AM",
  message: "Fix this test",
  worked: "29s",
  reply:
    "My last change removed `onCancel` from the dialog, so Escape did nothing. I added it again, and all 5 tests pass.",
} as const;

export const FIX_CALLS: readonly CallData[] = [
  catFile("fix-read", DIALOG_PATH, "6ms", "10:05:54 AM"),
  edit("fix-edit", DIALOG_PATH, { add: 1, del: 1 }, "0.1s", "10:06:03 AM"),
  bash("fix-test", "bun test src/search", "0.4s", "10:06:10 AM"),
];
