// The sample data of the html-preview scene: the session, its two turns, and its templates. The
// session, the code, and the notes are fictional.
import type { NavEntry } from "../../replicas/shell/nav";
import { NAV_SESSIONS } from "../../sample/nav";
import type { Session } from "../../sample/sessions";
import { WORKSPACE } from "../../sample/workspace";
import type { Weights } from "./ranking";

export const TITLE = "Tune the search ranking";

/** The session after the second turn. */
export const SESSION = {
  runtime: "claude",
  model: "claude-lyra-3",
  effort: "high",
  window: 200_000,
  used: 8.6,
} satisfies Session;
/** The context use after the first turn, in percent of the window. */
export const FIRST_USED = 6.2;

/** The first turn: the agent finds the score in the code and explains it. */
export const FIRST = {
  message: "How does search rank the notes?",
  time: "10:41:07 AM",
  worked: "8.2s",
  reply:
    "`scoreNote` adds three parts: the title match, the body match, and the last edit. Each part has the weight 1.0.",
};

/** The second turn: the visitor wants to try other weights, and the agent publishes a page. */
export const SECOND = {
  message: "Make it interactive. I want to try other weights.",
  time: "10:42:15 AM",
  intro: "I will publish a page that runs `scoreNote` on your notes.",
  publishTime: "10:42:19 AM",
  worked: "24s",
  final: "Drag a weight, and the notes rank again. Tell me the weights to keep.",
};

/** The title that the agent gives to its page. */
export const PAGE_TITLE = "Search ranking playground";

/** The weights that the visitor sets with the slider of the title match. */
export const TUNED: Weights = { title: 2.6, body: 1, recent: 1 };

/** The session in the sidebar, a session without a task. */
export const ENTRY = {
  workspace: WORKSPACE,
  id: "ranking-chat",
  title: TITLE,
  runtime: SESSION.runtime,
  selected: true,
} as const satisfies NavEntry;

/** The other sessions of the workspace. */
export const OTHERS: readonly NavEntry[] = [
  NAV_SESSIONS["sync-build"],
  NAV_SESSIONS["titles-spec"],
  NAV_SESSIONS["tags-chat"],
];

/** The full-screen view of the page. */
export type HtmlPreviewTemplate = "full-screen";
