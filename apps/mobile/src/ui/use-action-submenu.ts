import { useCallback, useLayoutEffect, useState } from "react";
import type { ActionMenuItem } from "./action-menu";

export type Submenu<Id extends string> = {
  id: string;
  title: string;
  items: readonly ActionMenuItem<Id>[];
};

/** Keep the displayed wake times fixed, but check the parent action against live menu items. */
export function useActionSubmenu<Id extends string>(
  items: readonly ActionMenuItem<Id>[],
  commandsBlocked: boolean,
  cancel: () => void,
) {
  const [submenu, setSubmenu] = useState<Submenu<Id> | null>(null);
  const available = useCallback(
    (id: string) => {
      const item = items.find((candidate) => candidate.id === id);
      if (!item?.submenu || item.disabled || (item.command && commandsBlocked)) return null;
      return item.submenu;
    },
    [commandsBlocked, items],
  );
  const openSubmenu = useCallback(
    (id: string) => {
      const menu = available(id);
      if (!menu) return false;
      setSubmenu({ id, title: menu.title, items: menu.items() });
      return true;
    },
    [available],
  );
  const back = useCallback(() => setSubmenu(null), []);
  useLayoutEffect(() => {
    if (submenu && !available(submenu.id)) {
      cancel();
      back();
    }
  }, [available, back, cancel, submenu]);
  return { submenu, openSubmenu, back };
}
