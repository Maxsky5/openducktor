import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  SUBAGENT_ROW_STATES,
  subagentIndentLevel,
} from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import type {
  SubagentTreeCounts,
  SubagentTreeRow,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { childState } from "./session-child-rows";

export const ROW_HEIGHT = 34;
/** The rows that the list renders before and after its visible rows. */
export const OVERSCAN_ROWS = 8;

/** The left padding of a row, before its indent. */
const ROW_PADDING = 8;
const INDENT = 16;
/** The center of the status dot of a row, from its indent and from its top. */
const DOT_X = 15;
export const DOT_Y = 16;
/** An elbow ends this far after the indent of its row, before the dot. */
const ELBOW_END = 4;

export const indentOf = (depth: number) => subagentIndentLevel(depth) * INDENT;

/**
 * The x position of the connector line of a level, below the status dot of its parent row. Deeper
 * levels share the column of level 3, because they keep its indent.
 */
const guideX = (level: number) => ROW_PADDING + (subagentIndentLevel(level) - 1) * INDENT + DOT_X;

export type Guides = { continues: boolean; ancestors: readonly number[] };

/** The connector lines of a row: vertical lines, each full or to the middle, and its elbow. */
export const treeConnectors = (depth: number, guide: Guides) => {
  if (depth === 0) return { lines: [], elbow: null };
  const own = guideX(depth);
  const columns = new Set(guide.ancestors.map(guideX));
  const lines = [...columns].filter((left) => left !== own).map((left) => ({ left, full: true }));
  lines.push({ left: own, full: guide.continues || columns.has(own) });
  return { lines, elbow: { left: own, width: ROW_PADDING + indentOf(depth) + ELBOW_END - own } };
};

/**
 * For each row: whether a later sibling follows it, and the levels of the ancestors whose
 * siblings follow them. These rows draw their connector lines through this row.
 */
export const treeGuides = (rows: readonly SubagentTreeRow[]): Guides[] => {
  const guides: Guides[] = [];
  // The levels that have a later sibling below the current row.
  const later: boolean[] = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { depth } = rows[index]!;
    const ancestors: number[] = [];
    for (let level = 1; level < depth; level += 1) if (later[level]) ancestors.push(level);
    guides[index] = { continues: later[depth] === true, ancestors };
    later[depth] = true;
    later.length = depth + 1;
  }
  return guides;
};

/**
 * The counts by state and the total, such as "2 running · 48 done · 50 subagents". A narrow panel
 * breaks the line only between counts.
 */
export const formatSubagentCounts = (counts: SubagentTreeCounts): string =>
  [
    ...SUBAGENT_ROW_STATES.filter((state) => counts[state] > 0).map(
      (state) => `${counts[state]} ${childState[state].label.toLowerCase()}`,
    ),
    plural(counts.total, "subagent"),
  ]
    .map((count) => count.replaceAll(" ", "\u00a0"))
    .join(" · ");
