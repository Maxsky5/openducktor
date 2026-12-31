import { useCallback, useLayoutEffect, useState } from "react";
import { type ActionMenuItem, isActionMenuItemDisabled } from "./action-menu-item";

type Submenu<Id extends string> = {
  id: string;
  title: string;
  items: readonly ActionMenuItem<Id>[];
};

type SubmenuOptions<Id extends string> = {
  items: readonly ActionMenuItem<Id>[];
  commandsBlocked: boolean;
  active: boolean;
  cancel: () => void;
};

export type ActionSubmenuState<Id extends string> = {
  submenu: Submenu<Id> | null;
  openSubmenu: (id: string) => boolean;
  back: () => void;
};

/** Keep the choices fixed while the parent action remains available. */
export function useActionSubmenu<Id extends string>({
  items,
  commandsBlocked,
  active,
  cancel,
}: SubmenuOptions<Id>): ActionSubmenuState<Id> {
  const [submenu, setSubmenu] = useState<Submenu<Id> | null>(null);
  const availableSubmenu = useCallback(
    (id: string) => {
      const item = items.find((candidate) => candidate.id === id);
      if (!item || isActionMenuItemDisabled(item, commandsBlocked)) return;
      return item.submenu;
    },
    [items, commandsBlocked],
  );
  const openSubmenu = useCallback(
    (id: string) => {
      const menu = availableSubmenu(id);
      if (!menu) return false;
      setSubmenu({ id, title: menu.title, items: menu.items() });
      return true;
    },
    [availableSubmenu],
  );
  const back = useCallback(() => setSubmenu(null), []);

  if (submenu && !active) setSubmenu(null);

  useLayoutEffect(() => {
    if (submenu && !availableSubmenu(submenu.id)) cancel();
  }, [availableSubmenu, cancel, submenu]);

  return { submenu, openSubmenu, back };
}
