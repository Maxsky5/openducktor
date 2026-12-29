// A menu of the mobile app, as action-menu.tsx and anchored-popover.tsx in apps/mobile/src/ui: a
// light scrim over the screen and a card next to its trigger, with an optional title line in small
// capitals and the actions with their icons. A destructive action shows in red after a divider. The
// card is 248 points wide. menus.ts places it next to its trigger, opens it, and closes it.
import type { LucideIcon } from "lucide-react";
import { Fragment, type ReactElement } from "react";
import { flag } from "../flag";
import { RoleIcon } from "../ui/RoleIcon";
import type { RoleId } from "../vocabulary";
import "./ActionMenu.css";

/** One action of a menu. An action that starts a session shows the icon of its role. */
export type MenuAction = {
  id: string;
  title: string;
  detail?: string;
  /** The action is destructive. It is the last one of its menu. */
  destructive?: boolean;
} & ({ icon: LucideIcon } | { role: RoleId });

type ActionMenuProps = {
  /** The hook that menus.ts uses to find the menu. */
  menu: string;
  /** The line over the actions, such as the role, the runtime, and the model of a session. */
  title?: string;
  actions: readonly MenuAction[];
};

function ActionIcon({ action }: { action: MenuAction }): ReactElement {
  return "role" in action ? <RoleIcon role={action.role} /> : <action.icon />;
}

export function ActionMenu({ menu, title, actions }: ActionMenuProps): ReactElement {
  return (
    <div className="mob-menu-layer" data-menu={menu} hidden>
      <i className="mob-menu-scrim" />
      <div className="mob-menu" data-menu-card="">
        {title && <span className="mob-menu-title">{title}</span>}
        {actions.map((action) => (
          <Fragment key={action.id}>
            {action.destructive && <i className="mob-menu-divider" />}
            <span
              className="mob-menu-item"
              data-destructive={flag(action.destructive)}
              data-menu-item={action.id}
              data-feedback="highlight"
            >
              <ActionIcon action={action} />
              <span className="mob-menu-item-text">
                <span>{action.title}</span>
                {action.detail && <span className="mob-menu-item-detail">{action.detail}</span>}
              </span>
            </span>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
