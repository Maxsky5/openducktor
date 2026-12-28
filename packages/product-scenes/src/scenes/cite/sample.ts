// The sample data of the cite scene: the workspace session about the tags that drop, the reply with
// the passage, the comment, and the answer. The session and the code are fictional.
import { CHAT_TITLES } from "../../sample/chats";
import { NAV_SESSIONS } from "../../sample/nav";
import type { NavEntry } from "../../replicas/shell/nav";
import type { Session } from "../../sample/sessions";

export const TITLE = CHAT_TITLES.tags;

/** The session after the second turn. */
export const SESSION = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "high",
  window: 200_000,
  used: 11.8,
} satisfies Session;
/** The context use after the first turn, in percent of the window. */
export const FIRST_USED = 11.2;

/** The first turn: the reply explains the bug and gives a fix in three steps. */
export const FIRST = {
  message: "Tags drop when I sync two devices. How do we fix it?",
  time: "02:16:32 PM",
  worked: "19s",
  cause: "`mergeNote` keeps only the tags of the device that syncs last. The fix:",
  steps: [
    "Record each tag change with its time and its device.",
    "On sync, apply the changes of all devices in time order.",
  ],
  /** The passage: the third step. */
  passage: "Delete the change log after each sync.",
  scope: "The change stays in `mergeNote`, with a new test for two devices.",
};

/** The source of the comment: citationSourceLabel of chat-citations.ts for a reply. */
export const SOURCE = "Agent message";
/** The comment of the visitor on the passage. */
export const COMMENT = "A phone that was offline for a week still needs it.";

/** The second turn: the message carries the comment, and the agent answers that point. */
export const SECOND = {
  message: "The rest is good.",
  time: "02:18:05 PM",
  worked: "4.1s",
  answer: "You are right. That phone would drop its tags again. Step 3 is now:",
  step: "Delete a change only when every device has it.",
};

/** The session in the sidebar, a session without a task. */
export const ENTRY = {
  ...NAV_SESSIONS["tags-chat"],
  time: "now",
  selected: true,
} satisfies NavEntry;

/** The other sessions of the workspace. */
export const OTHERS: readonly NavEntry[] = [
  NAV_SESSIONS["sync-build"],
  NAV_SESSIONS["titles-spec"],
];
