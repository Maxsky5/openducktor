import { useState } from "react";
import type { ModelDefaultRow } from "./model-defaults";

type FoldableRow = Pick<ModelDefaultRow, "key" | "slot" | "isInherited"> &
  Partial<Pick<ModelDefaultRow, "exceptions">>;

const NO_KEYS: ReadonlySet<string> = new Set();

const followsDefault = ({ slot, isInherited, exceptions }: FoldableRow): boolean =>
  slot.kind === "role" && isInherited && !exceptions?.length;

/**
 * Puts the roles that use the default model under one row, because they repeat it. A role that
 * showed its own model keeps its place after a clear, until the page shows another scope. A role
 * that gets its own model under that row moves out of it when the row closes.
 */
export function useShownDefaults<Row extends FoldableRow>(
  defaults: readonly Row[],
  /** The level or the repository that the page shows. */
  scope: string | null,
) {
  const [isExpanded, setExpanded] = useState(false);
  const [visit, setVisit] = useState<{ scope: string | null; keys: ReadonlySet<string> }>({
    scope,
    keys: NO_KEYS,
  });
  const isSameVisit = visit.scope === scope;
  const seen = isSameVisit ? visit.keys : NO_KEYS;
  const added =
    isExpanded && isSameVisit
      ? []
      : defaults.filter((row) => !followsDefault(row) && !seen.has(row.key));
  if (added.length || !isSameVisit)
    setVisit({ scope, keys: new Set([...seen, ...added.map((row) => row.key)]) });
  const isFolded = (row: Row) => row.slot.kind === "role" && !seen.has(row.key);
  return {
    shown: defaults.filter((row) => !isFolded(row)),
    folded: defaults.filter(isFolded),
    isExpanded,
    setExpanded,
  };
}
