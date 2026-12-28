// The sample data of the anywhere scene. The Builder of the search shortcut task runs on Codex on
// the computer of the visitor, and the phone shows the same session. The request, the calls, and
// the replies are the ones of the Needs you scene of the mobile app. The messages and the times
// are fictional.
import type { CallData } from "../../replicas/transcript/model";
import type { RailTones } from "../../replicas/studio/model";
import type { NavEntry } from "../../replicas/shell/nav";
import type { RailStep } from "../../replicas/mobile/MobileRail";
import type { MobileCall } from "../../replicas/mobile/ToolRun";
import { bash, edit } from "../../sample/calls";
import { BUILDER_RAIL, BUILDER_TOOLS } from "../../sample/mobile";
import { NAV_SESSIONS } from "../../sample/nav";
import type { Session } from "../../sample/sessions";
import type { Activity, RoleId } from "../../replicas/vocabulary";
import { BUILDER_SESSION, FRAMES, HOOK_PATH, TEST_PATH } from "../../sample/studio";

/** The Builder session of the task in the sidebar and on the phone. */
export const BUILDER_ENTRY: NavEntry = { ...NAV_SESSIONS["shortcut-build"], selected: true };

/** The sessions of the sidebar in the static frame: the Builder settled at the top of Recent. */
export const NAV: readonly NavEntry[] = [
  { ...BUILDER_ENTRY, status: "ai_review", running: false, tone: "done", time: "now" },
  NAV_SESSIONS["focus-qa"],
  NAV_SESSIONS["sync-build"],
  NAV_SESSIONS["titles-spec"],
  NAV_SESSIONS["typing-qa"],
  NAV_SESSIONS["tags-chat"],
];

/** The session after its last turn. */
export const SESSION = { ...BUILDER_SESSION, used: 31.5 } satisfies Session;

/** The steps of the workflow rail while the Builder works, waits, and after the build. */
export const TONES = {
  working: ["done", "done", "in_progress", "blocked"],
  waiting: ["done", "done", "waiting_input", "blocked"],
  idle: FRAMES.build.tones,
} as const satisfies Record<Activity, RailTones>;

/** The quick action of the task: the Builder starts it, and the finished build asks for a review. */
export const ACTIONS = { build: "Start Implementation", review: FRAMES.build.action } as const;

/** The time of a message in the desktop app, which writes two digits for the hour. */
export const desktopTime = (time: string): string => time.padStart("00:00:00 AM".length, "0");

/** The workflow event that ends the build, as the title of its card. The time is that of the phone. */
export const COMPLETED = {
  title: "Build Completed",
  duration: "38ms",
  time: "9:48:55 AM",
} as const;

/** The message that the visitor types on the phone. */
export const MESSAGE = { text: "Also handle Ctrl+K on Windows and Linux.", time: "9:49:32 AM" };

/** The replies of the Builder. Backticks mark the inline code. */
export const REPLIES = {
  ready: "The hook and the search dialog are ready. I run the search tests next.",
  passed: "`Cmd+K` opens search from every page. 5 tests pass.",
  fixed: "The hook now takes both keys. I run the tests again.",
  answer: "`Ctrl+K` opens search on Windows and Linux too. 7 tests pass.",
} as const;

/** The tool calls of the desktop transcript, by the run that holds them. */
export const CALLS = {
  lookups: [
    bash("guide", "cat AGENTS.md", "18ms", "09:46:35 AM", "read"),
    bash("keymap", "sed -n '1,120p' src/app/keymap.ts", "21ms", "09:46:38 AM", "read"),
    bash("list", "ls src/search", "15ms", "09:46:41 AM", "read"),
  ],
  tests: [bash("test", "bun test src/search", "2.4s", "09:48:51 AM")],
  fix: [
    edit("keys", HOOK_PATH, { add: 6, del: 2 }, "0.2s", "09:49:38 AM"),
    edit("cases", TEST_PATH, { add: 18, del: 0 }, "0.2s", "09:49:40 AM"),
  ],
  retests: [bash("retest", "bun test src/search", "2.6s", "09:49:44 AM")],
} as const satisfies Record<string, readonly CallData[]>;

/** A file edit on the phone. */
function fileEdit(path: string, time: string): MobileCall {
  return {
    type: "file_edit",
    kind: "edit",
    name: "edit",
    text: path,
    code: true,
    duration: "0.2s",
    time,
  };
}

/** The tool calls of the phone transcript: the same calls, in the format of the mobile app. */
export const PHONE_TOOLS = {
  guide: BUILDER_TOOLS.guide,
  keymap: BUILDER_TOOLS.keymap,
  list: BUILDER_TOOLS.list,
  test: BUILDER_TOOLS.test,
  keys: fileEdit(HOOK_PATH, "9:49:38 AM"),
  cases: fileEdit(TEST_PATH, "9:49:40 AM"),
  retest: { ...BUILDER_TOOLS.test, duration: "2.6s", time: "9:49:44 AM" },
} as const satisfies Record<string, MobileCall>;

/** The tool runs of the phone transcript. */
export const PHONE_RUNS = {
  lookups: ["guide", "keymap", "list"],
  tests: ["test"],
  fix: ["keys", "cases"],
  retests: ["retest"],
} as const satisfies Record<string, readonly (keyof typeof PHONE_TOOLS)[]>;

/** The workflow rail of the phone while the Builder works, waits, and after the build. */
export const PHONE_RAIL = {
  working: BUILDER_RAIL,
  waiting: { ...BUILDER_RAIL, build: { tone: "waiting_input", mark: "waiting" } },
  idle: {
    ...BUILDER_RAIL,
    build: { tone: "done", mark: "done" },
    qa: { tone: "available", mark: "available" },
  },
} as const satisfies Record<Activity, Record<RoleId, RailStep>>;
