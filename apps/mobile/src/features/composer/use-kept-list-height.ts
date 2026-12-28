import { useState } from "react";

type OpenList = { menu: string; rowCount: number; loadsLateRows: boolean };

/**
 * The list grows upward from the composer field. When late rows arrive, the list keeps its height
 * until the query changes, so no shown row moves. The user scrolls to the late rows. `menu` names
 * the open list with its query. The kept height is null while the list has its normal height.
 */
export function useKeptListHeight({ menu, rowCount, loadsLateRows }: OpenList) {
  const [height, setHeight] = useState(0);
  const [last, setLast] = useState<OpenList & { keptHeight: number | null }>({
    menu,
    rowCount,
    loadsLateRows,
    keptHeight: null,
  });
  if (last.menu !== menu || last.rowCount !== rowCount || last.loadsLateRows !== loadsLateRows) {
    const hasLateRows = last.loadsLateRows && last.rowCount > 0 && rowCount > last.rowCount;
    // Late rows can come before the layout of the first rows. The empty list then has no height.
    const keptHeight = last.keptHeight ?? (hasLateRows && height > 0 ? height : null);
    setLast({ menu, rowCount, loadsLateRows, keptHeight: last.menu === menu ? keptHeight : null });
  }
  return { keptHeight: last.keptHeight, onListHeight: setHeight };
}
