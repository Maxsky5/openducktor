// The sample data of the handoff scene: a workspace session that plans the offline sync on Codex,
// and then builds it on Claude. The session, the messages, and the models are fictional.
import type { NavData, NavEntry } from "../../replicas/shell/nav";
import type { CallData } from "../../replicas/transcript/model";
import { bash, edit, readFile } from "../../sample/calls";
import type { ModelRef } from "../../sample/models";
import { NAV_SESSIONS } from "../../sample/nav";
import type { Session } from "../../sample/sessions";
import { WORKSPACE } from "../../sample/workspace";

/** The title of the session. */
export const TITLE = "Make sync work offline";

/** The session on Codex, which plans the work. */
export const CODEX = {
  runtime: "codex",
  model: "gpt-6-astra",
  effort: "high",
  window: 400_000,
  used: 8.9,
  speed: "standard",
} satisfies Session;

/** The same session on Claude, after the turn that builds the plan. */
export const CLAUDE = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "high",
  window: 200_000,
  used: 21,
} satisfies Session;

/** The model whose effort bars the visitor uses in the picker. */
export const TARGET: ModelRef = { runtime: CLAUDE.runtime, model: CLAUDE.model };

/** The turn of the session on Codex. */
export const PLAN_TURN = {
  time: "10:12:06 AM",
  message: "Plan how sync can keep the edits that people make offline.",
  worked: "48s",
  reply:
    "Keep a queue of the edits on the device. When the connection returns, sync sends the queue in order, and the newest edit of a note wins.",
} as const;

/** The message that hands the session to Claude, and its turn. Claude gets the earlier turn. */
export const BUILD_TURN = {
  time: "10:15:32 AM",
  message: "Build the queue and test it.",
  worked: "1m36s",
  reply:
    "Edits made offline now wait in the queue, and sync sends them in order when the connection returns. All 7 tests pass.",
} as const;

/** The calls of the turn on Claude Code. */
export const BUILD_CALLS: readonly CallData[] = [
  readFile("read-client", "src/sync/client.ts", "8ms", "10:15:39 AM"),
  edit("queue", "src/sync/offline-queue.ts", { add: 58, del: 0 }, "0.2s", "10:16:04 AM"),
  edit("client", "src/sync/client.ts", { add: 12, del: 3 }, "0.1s", "10:16:21 AM"),
  edit("queue-test", "src/sync/offline-queue.test.ts", { add: 44, del: 0 }, "0.2s", "10:16:47 AM"),
  bash("test", "bun test src/sync", "1.8s", "10:17:02 AM"),
];

/** The session in the sidebar at the end: on Claude, with its new turn done. */
export const ENTRY = {
  workspace: WORKSPACE,
  id: "handoff",
  title: TITLE,
  runtime: CLAUDE.runtime,
  laterRuntime: CODEX.runtime,
  time: "now",
  selected: true,
} as const satisfies NavEntry;

/** The other sessions of the sidebar: a Builder that runs, and two older sessions. */
const OTHERS = [
  NAV_SESSIONS["shortcut-build"],
  NAV_SESSIONS["titles-spec"],
  NAV_SESSIONS["tags-chat"],
] as const;

export const NAV: NavData = { scope: "current", entries: [ENTRY, ...OTHERS] };

/** The sidebar at the start: the session is on Codex, two minutes after its turn. */
export const START_NAV: readonly NavEntry[] = [
  { ...ENTRY, runtime: CODEX.runtime, time: "2m" },
  ...OTHERS,
];
