import { useState } from "react";

type MenuRow = { readonly id: string };

/** Keeps the shown rows in their order and puts new rows after them. */
const keepShownOrder = <Row extends MenuRow>(shown: readonly Row[], rows: Row[]): Row[] => {
  const newRows = new Map(rows.map((row) => [row.id, row]));
  const kept: Row[] = [];
  for (const { id } of shown) {
    const row = newRows.get(id);
    if (row) kept.push(row);
    newRows.delete(id);
  }
  return [...kept, ...newRows.values()];
};

/**
 * Keeps the rows of an open menu in place when more rows load, so the highlighted row stays the
 * same. `menu` names the open menu with its query, or is null while the menu is closed.
 */
export const useStableMenuRows = <Row extends MenuRow>(rows: Row[], menu: string | null): Row[] => {
  const [shown, setShown] = useState({ menu, source: rows, rows });
  if (shown.menu === menu && shown.source === rows) return shown.rows;
  const stableRows = menu !== null && shown.menu === menu ? keepShownOrder(shown.rows, rows) : rows;
  setShown({ menu, source: rows, rows: stableRows });
  return stableRows;
};
