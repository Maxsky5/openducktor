import type {
  HardwareNavigationKey,
  HardwareNavigationKeys,
} from "../../../modules/openducktor-keyboard";
import type { ComposerTrigger } from "./composer-segments";
import type { ComposerSuggestions } from "./use-composer-suggestions";

/** What the composer does for one hardware keyboard Enter press. */
export type HardwareEnterAction =
  /** Shift+Enter: the native view has already inserted the line break. */
  | "line_break"
  /** Enter while the suggestion list shows rows picks its first suggestion. */
  | "pick_suggestion"
  | "send"
  /**
   * Enter while send is closed, or while the suggestion list loads or has no row, does nothing,
   * so the draft stays as it is.
   */
  | "none";

/**
 * Decides one hardware Enter press. Plain Enter sends and Shift+Enter adds a line. While the
 * suggestion list shows, Enter never sends, as on desktop: the typed query is not a message. The
 * software keyboard Return key sends no event, so it always adds a line.
 */
export const resolveHardwareEnter = ({
  shift,
  suggestionRows,
  sendAllowed,
}: {
  shift: boolean;
  /** The rows of the suggestion list, or null while no list shows. */
  suggestionRows: number | null;
  sendAllowed: boolean;
}): HardwareEnterAction => {
  if (shift) return "line_break";
  if (suggestionRows !== null) return suggestionRows > 0 ? "pick_suggestion" : "none";
  return sendAllowed ? "send" : "none";
};

/**
 * The rows that hardware Enter sees. Without a pull request row, Enter acts as if no `#` picker
 * were open, so that ordinary `#` text stays usable.
 */
export const suggestionRowsForEnter = (
  trigger: ComposerTrigger | null,
  suggestions: ComposerSuggestions,
): number | null => {
  if (!trigger) return null;
  if (trigger.kind === "pull_request" && suggestions.items.length === 0) return null;
  return suggestions.items.length;
};

/** What the suggestion list does for one hardware navigation key. */
export type SuggestionKeyAction =
  | { kind: "move"; direction: 1 | -1 }
  | { kind: "pick" }
  | { kind: "dismiss" }
  | { kind: "none" };

/**
 * Up and Down move the highlight, Tab inserts the highlighted row, and Escape closes the list
 * until the caret leaves its trigger text, as on desktop. Without rows, only Escape acts.
 */
export const resolveSuggestionKey = (
  key: HardwareNavigationKey,
  rowCount: number,
): SuggestionKeyAction => {
  if (key === "escape") return { kind: "dismiss" };
  if (rowCount === 0) return { kind: "none" };
  if (key === "tab") return { kind: "pick" };
  return { kind: "move", direction: key === "up" ? -1 : 1 };
};

/**
 * The hardware keys that an active trigger takes. Escape closes the trigger, also before its
 * list shows, such as while the first pull request read runs. Tab and the arrow keys reach the
 * list only while it has rows, so they keep their usual action otherwise.
 */
export const suggestionNavigationKeys = (
  triggerActive: boolean,
  suggestions: Pick<ComposerSuggestions, "items">,
): HardwareNavigationKeys => {
  if (!triggerActive) return "none";
  return suggestions.items.length > 0 ? "all" : "escape";
};
