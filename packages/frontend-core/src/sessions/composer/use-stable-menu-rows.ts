import { useMemo, useState } from "react";

type MenuRow = { readonly id: string };

/**
 * Keeps the rows of an open menu in place when more rows load: the shown rows keep their order, and
 * new rows come after them. So the highlighted row stays the same. `menu` names the open menu with
 * its query, or is null while the menu is closed.
 *
 * Only the row IDs count, so a caller can give a new array at each render.
 */
export const useStableMenuRows = <Row extends MenuRow>(rows: Row[], menu: string | null): Row[] => {
  const [shown, setShown] = useState<{ menu: string | null; ids: string }>({ menu, ids: "" });
  const shownIds = menu !== null && shown.menu === menu ? shown.ids : "";
  const stableRows = useMemo(() => {
    if (shownIds === "") return rows;
    const parsed: string[] = JSON.parse(shownIds);
    const positions = new Map(parsed.map((id, index) => [id, index]));
    const positionOf = ({ id }: Row): number => positions.get(id) ?? positions.size;
    return rows.toSorted((left, right) => positionOf(left) - positionOf(right));
  }, [rows, shownIds]);
  const ids = menu === null ? "" : JSON.stringify(stableRows.map(({ id }) => id));
  if (shown.menu !== menu || shown.ids !== ids) setShown({ menu, ids });
  return stableRows;
};
