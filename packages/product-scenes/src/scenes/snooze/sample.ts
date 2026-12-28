// The sample data of the snooze scene: the sessions of the sidebar, the choices of the snooze menu
// on a Thursday at 2:10 PM, the session that shows in the page, and the question of the snoozed
// Builder. src/copied-snooze.test.ts makes the choices and the times with the product.
import type { NavData, NavEntry } from "../../replicas/shell/nav";
import type { SnoozeChoice } from "../../replicas/shell/SnoozeMenu";
import type { CallData } from "../../replicas/transcript/model";
import { sessionNotification } from "../../replicas/vocabulary";
import { bash, readFile } from "../../sample/calls";
import { NAV_SESSIONS } from "../../sample/nav";
import type { Session } from "../../sample/sessions";
import { TASKS } from "../../sample/tasks";

/** The time of the menu: Thursday, 2:10 PM, on the clock of the device. */
export const NOW = { year: 2026, month: 12, day: 17, hour: 14, minute: 10 } as const;

/** The choices of the menu at that time, with their wake times. */
export const CHOICES = [
  { id: "1h", label: "1 hour", wake: "3:10 PM" },
  { id: "3h", label: "3 hours", wake: "5:10 PM" },
  { id: "evening", label: "This evening", wake: "6:00 PM" },
  { id: "tomorrow", label: "Tomorrow", wake: "Fri 9:00 AM" },
  { id: "next_week", label: "Next week", wake: "Mon 9:00 AM" },
  { id: "indefinite", label: "Indefinitely" },
  { id: "custom", label: "Custom…" },
] as const satisfies readonly SnoozeChoice[];

/** The choice that the visitor picks, and the time until it wakes the session. */
export const PICKED = { choice: "tomorrow", left: "19h" } as const;

/** The Builder that runs. The visitor snoozes it. */
export const BUILDER = {
  ...NAV_SESSIONS["sync-build"],
  snoozable: true,
} as const satisfies NavEntry;

/** The chat that the visitor works in. */
const CHAT = {
  ...NAV_SESSIONS["tags-chat"],
  running: true,
  selected: true,
  snoozable: true,
} as const satisfies NavEntry;

/** The other sessions: one that ended, and one that sleeps until Monday at 9:00 AM. */
const OTHERS = [
  { ...NAV_SESSIONS["titles-spec"], snoozable: true },
  { ...NAV_SESSIONS["typing-qa"], snooze: { left: "4d" }, snoozable: true },
] as const satisfies readonly NavEntry[];

/** The sidebar with the Snoozed group open: it starts folded, and the visitor opened it before. */
const sidebar = (builder: NavEntry): NavData => ({
  scope: "current",
  entries: [builder, CHAT, ...OTHERS],
  collapsed: [],
});

/** The first frame: the Builder runs. */
export const START_NAV = sidebar(BUILDER);

/** The last frame: the Builder asks its question in Needs you. */
export const ASKED_NAV = sidebar({ ...BUILDER, attention: "Question" });

/** The chat of the page, on Claude Code. */
export const SESSION = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "high",
  window: 200_000,
  used: 14.6,
} satisfies Session;

/** The message of the chat, and the calls and the text of its agent. */
export const MESSAGE = {
  time: "02:08:41 PM",
  text: "Tags that I add offline are gone after the next sync. Find out why.",
} as const;

export const CALLS: readonly CallData[] = [
  bash("search", "rg -n 'mergeTags' src/sync", "74ms", "02:08:47 PM"),
  readFile("read-merge", "src/sync/merge-tags.ts", "12ms", "02:08:49 PM"),
  bash("test", "bun test src/sync/merge-tags.test.ts", "2.4s", "02:09:02 PM"),
];

export const FINDING =
  "The merge keeps the tag list with the newest note, so a tag that you add offline loses to a later edit of the text. I will merge the tags one by one and add a test for this case.";

/** The question of the Builder, as the notification shows it. */
export const QUESTION = sessionNotification(
  "Builder",
  TASKS.b8t1.title,
  "Should the offline error stay until sync works again, or go after 10 seconds?",
);

/** The menu of the snooze button. */
export type SnoozeTemplate = "menu";
