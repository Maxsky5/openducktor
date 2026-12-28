// The sample data of the delegate scene. The Builder of the search shortcut runs on Codex, and the
// visitor asks it to give a review to a Claude model while it writes the tests. The reviewer finds
// that the hook does not check event.repeat, and the Builder fixes line 10. The models, the code,
// and the times are fictional.
import type { GitFile, StudioFrame } from "../../replicas/studio/model";
import { bash, edit, readFile } from "../../sample/calls";
import { CATALOGS, type ModelRef, modelName, RUNTIME_LABELS } from "../../sample/models";
import type { Session } from "../../sample/sessions";
import { BUILD_FILES, BUILDER_SESSION, HOOK_PATH, TEST_PATH } from "../../sample/studio";
import { settled, STORY_SESSIONS, studioNav } from "../../sample/studio-nav";

/** The Builder session at the end of the scene. */
export const PARENT = { ...BUILDER_SESSION, used: 19.6 } satisfies Session;
/** The context use of the Builder before the message, in percent of its window. */
export const USED_BEFORE = 16.2;

/** The session of the reviewer: a Claude model with a window of 200K tokens. */
export const REVIEWER = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "high",
  window: 200_000,
  used: 7.4,
} satisfies Session;
const REVIEWER_NAME = modelName(REVIEWER);

/** The last frame: the turn of the Builder ended, and the panel shows the tab of the reviewer. */
export const FRAME = {
  tones: ["done", "done", "in_progress", "blocked"],
  selected: "build",
  action: "Start Implementation",
  actionDisabled: false,
  session: PARENT,
  panel: "child",
  checksTab: false,
  focus: "chat",
  nav: studioNav(settled("build", "in_progress")),
} as const satisfies StudioFrame;

/** The first frame: the Builder is idle, and the panel shows its uncommitted changes. */
export const FIRST_FRAME = {
  ...FRAME,
  session: { ...PARENT, used: USED_BEFORE },
  panel: "diffs",
  nav: studioNav(settled("build", "in_progress", "2m")),
} as const satisfies StudioFrame;

export const BUILDER_NAV = STORY_SESSIONS.build.id;

/** The files of the change at the end, and those of the change before the tests. */
export const FILES: readonly GitFile[] = BUILD_FILES;
export const FILES_BEFORE = FILES.filter((file) => file.path !== TEST_PATH);

/** The query after `@`. It matches the Claude models by their id. */
export const QUERY = "claude";
/** The rows of the menu for the query, in the order of the catalog. The visitor picks the first. */
export const MODELS: readonly ModelRef[] = CATALOGS.claude
  .filter((model) => model.id.includes(QUERY))
  .map((model) => ({ runtime: "claude", model: model.id }));

/** The other sessions of the task, which a bare `@` lists first, and the time since each one. */
export const TASK_SESSIONS = [
  { role: "planner", title: "Planner", activity: "12m ago" },
  { role: "spec", title: "Spec", activity: "18m ago" },
] as const;

/** The section headers of the menu for a bare `@`: referenceMenuSectionHeaders. */
export const MENU_SECTIONS = { task: "This task", files: "Files" } as const;

/** The first files of the checkout, which the menu lists after the sessions. */
export const FILE_ROWS = ["AGENTS.md", "README.md", "package.json"];
/** The number of rows of the menu for a bare `@`: the sessions and the first 20 files. */
export const REFERENCE_COUNT = TASK_SESSIONS.length + 20;

/** The message of the visitor, around the model. */
export const MESSAGE = {
  before: "Ask ",
  after: " to review the uncommitted changes while you write the tests.",
};

/** The title that the Builder gives to the run. */
export const TITLE = "Review the shortcut";

/** The prompt that the Builder writes for the reviewer. */
export const PROMPT =
  "Review the uncommitted changes of this checkout. Check the shortcut on macOS and Windows, in text fields, and while the keys are held down. Report each problem with its file and line. Do not edit files.";

/** The seconds of the run, and its times. */
export const RUN = { seconds: 23, start: "09:52:11 AM", prompt: "09:52:12 AM" };

/** The calls of the reviewer. */
export const REVIEW_CALLS = [
  bash("child-diff", "git diff", "18ms", "09:52:15 AM"),
  readFile("child-read", HOOK_PATH, "9ms", "09:52:18 AM"),
];

/** The reply of the reviewer. Backticks mark the inline code. */
export const REPLY = [
  "One problem: while the keys are held down, search opens again on each key repeat. Line 10 of `use-search-shortcut.ts` does not check `event.repeat`.",
  "The modifier keys are correct on both systems, and the text fields keep their keys.",
];
/** The start of the reply on the card, as markdownPreviewText writes it. The card shows one line. */
export const PREVIEW = REPLY.join("\n\n").replaceAll("`", "");

/** The calls of the Builder: the tests while the reviewer works, then the fix and its test. */
export const WRITE_TESTS = edit("tests", TEST_PATH, { add: 64, del: 0 }, "41ms", "09:52:13 AM");
export const RUN_TESTS = bash("run", "bun test src/search", "2.4s", "09:52:16 AM");
export const FIX = edit("fix", HOOK_PATH, { add: 1, del: 1 }, "22ms", "09:52:38 AM");
export const COVER = edit("cover", TEST_PATH, { add: 11, del: 0 }, "19ms", "09:52:41 AM");
export const RUN_AGAIN = bash("rerun", "bun test src/search", "2.3s", "09:52:42 AM");

/** The messages of the Builder before and after the review. */
export const EARLIER = {
  worked: "2m41s",
  text: "`Cmd+K` on macOS and `Ctrl+K` on Windows and Linux now open the search dialog. The hook has no tests yet, and I did not commit the change.",
};
export const SENT_TIME = "09:52:08 AM";
export const RESULT = {
  worked: "38s",
  text: `${REVIEWER_NAME} found one problem: search opened again on each repeat of a held key. I fixed line 10 of \`use-search-shortcut.ts\` and added a test for it. All 6 tests pass.`,
};

export const ALT = `The session page of the task Open search with a keyboard shortcut. The Builder runs on Codex, and the right panel shows its three changed files. The visitor types Ask @claude in the composer, and the References menu lists the ${RUNTIME_LABELS.claude} models. The visitor selects ${REVIEWER_NAME}, and the name shows in the draft with the ${RUNTIME_LABELS.claude} icon. The visitor asks for a review of the uncommitted changes while the Builder writes the missing tests, and sends the message. A card with the ${RUNTIME_LABELS.claude} icon, a glowing blue dot, and the title ${TITLE} shows in the transcript, with the state Running and a run time that counts up. The Builder adds the test file and runs the tests. The visitor opens the card, and the session of the subagent opens in a tab of the right panel, with its prompt, its two tool calls, and its reply. The subagent finishes, the dot turns green, and the card shows the start of the reply. The Builder gets the result, fixes the line that the review names, runs the tests again, and tells the visitor what ${REVIEWER_NAME} found.`;
