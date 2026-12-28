// The sample data of the side-chat scene. The Builder of the search shortcut rebases its branch and
// runs all the tests, on Codex. Meanwhile the visitor asks a question in a side chat, which starts
// from the last turn that ended. The models, the code, and the times are fictional.
import type { GitFile, StudioFrame } from "../../replicas/studio/model";
import { bash, catFile } from "../../sample/calls";
import { COMMANDS } from "../../sample/commands";
import type { Session } from "../../sample/sessions";
import { BUILD_FILES, BUILDER_SESSION, TEST_PATH } from "../../sample/studio";
import { settled, STORY_SESSIONS, studioNav } from "../../sample/studio-nav";

/** The Builder session at the end of the scene, and its context use before the turn, in percent. */
export const PARENT = { ...BUILDER_SESSION, used: 24.3 } satisfies Session;
export const USED_BEFORE = 22.8;
/** The side chat uses the model of its parent. */
export const CHILD = { ...PARENT, used: 23.1 } satisfies Session;

/** The last frame: the turn of the Builder ended, and the panel shows the side chat. */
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

/** The first frame: the Builder works on its turn, and the panel shows the Diffs tab. */
export const FIRST_FRAME = {
  ...FRAME,
  session: { ...PARENT, used: USED_BEFORE },
  panel: "diffs",
  nav: studioNav({
    ...STORY_SESSIONS.build,
    status: "in_progress",
    tone: "in_progress",
    running: true,
    selected: true,
  }),
} as const satisfies StudioFrame;

export const BUILDER_NAV = STORY_SESSIONS.build.id;
export const FILES: readonly GitFile[] = BUILD_FILES;

/** The /side command of OpenDucktor: SIDE_COMMAND of use-chat-composer-slash-commands.ts. */
export const SIDE_COMMAND = {
  trigger: "side",
  source: "system",
  description: "Side chat",
  hint: "<question>",
} as const;

/**
 * The slash menu of a Codex session, as mergeSlashCommands orders it: /compact, /goal, and /side of
 * OpenDucktor, then the reusable prompts of the workspace.
 */
export const SLASH_COMMANDS: readonly {
  trigger: string;
  source: string;
  description: string;
  hint?: string;
}[] = [
  {
    trigger: "compact",
    source: "system",
    description: "Summarize the current session to reduce context size",
  },
  {
    trigger: "goal",
    source: "system",
    description: "Keep working until the objective is met",
    hint: "<objective> | pause | resume | clear",
  },
  SIDE_COMMAND,
  ...COMMANDS.map((command) => ({ ...command, source: "custom" })),
];

/** The question of the visitor, which names the side chat. */
export const QUESTION = "Which tests cover this change?";

/** The turn that ended before the scene. The side chat starts from it. */
export const EARLIER = {
  worked: "3m12s",
  paragraphs: [
    "I committed the change on the task branch. `bun test src/search`: 5 tests pass.",
    "The hook opens search with `Cmd+K` on macOS and `Ctrl+K` elsewhere. It does nothing with `Shift`, in text fields, or in the note editor.",
  ],
};

/** The message of the turn that runs. */
export const MESSAGE = {
  time: "10:06:41 AM",
  text: "Rebase the branch on main, run all the tests, then push it.",
};

/** The calls of the Builder. The tests run while the visitor asks. */
export const REBASE = bash("rebase", "git rebase origin/main", "184ms", "10:06:44 AM");
export const TESTS = bash("all-tests", "bun test", "41s", "10:06:47 AM");
export const PUSH = bash("push", "git push --force-with-lease", "1.3s", "10:07:31 AM");
export const RESULT = {
  worked: "54s",
  text: "The branch is on top of `main`, and all 214 tests pass. I pushed it to `origin`.",
};

/** The calls and the reply of the side chat. */
export const ASKED_TIME = "10:07:02 AM";
export const CHILD_CALLS = [
  bash("child-search", 'rg -l "useSearchShortcut" src', "31ms", "10:07:05 AM", "search"),
  catFile("child-read", TEST_PATH, "6ms", "10:07:07 AM"),
];
export const ANSWER = {
  worked: "9.2s",
  paragraphs: [
    "`use-search-shortcut.test.ts` covers it with 5 tests: `Cmd+K`, `Ctrl+K`, `Shift`, text fields, and the note editor.",
    "No test holds the keys down, so a key repeat is not covered.",
  ],
};

/** The text that the visitor types after the chip. */
export const FOLLOW_UP = "Add that test.";

export const ALT = `The session page of the task Open search with a keyboard shortcut. The Builder works: it runs all the tests after a rebase, and the right panel shows the Diffs tab. The visitor types /side in the composer, and the slash menu shows the Side chat command. The visitor adds the question ${QUESTION} and sends it. A side chat opens in a tab of the right panel. It shows Starting side chat, then the last reply of the Builder and the question. The side chat reads the tests and answers, while the Builder on the left finishes the tests, pushes the branch, and ends its turn. Then the visitor selects Mention in parent. A chip with the title of the side chat shows in the composer of the Builder, and the visitor types ${FOLLOW_UP} after it.`;
