// The menu of the snooze button of a session row: SessionRowSnoozeButton of
// session-row-snooze-button.tsx opens a DropdownMenu with SessionSnoozeChoices of
// session-snooze-menu.tsx. A timed choice shows its wake time at the right, and a separator keeps
// the choices without a preset time apart. A scene opens the menu with snooze-menu.ts, and
// `data-hover` shows the item under the pointer.
import { Fragment, type ReactElement } from "react";
import "../ui/Menu.css";
import "./SnoozeMenu.css";

/** The choices of sessionSnoozeChoices in session-snooze.ts. A scene finds an item by its ID. */
export type SnoozeChoiceId =
  | "1h"
  | "3h"
  | "evening"
  | "tomorrow"
  | "next_week"
  | "indefinite"
  | "custom";

/** A choice with its wake time, as formatSessionWakeTime writes it for the time of the menu. */
export type SnoozeChoice = {
  readonly id: SnoozeChoiceId;
  readonly label: string;
  readonly wake?: string;
};

export function SnoozeMenu({ choices }: { choices: readonly SnoozeChoice[] }): ReactElement {
  return (
    <div className="ui-menu nsm">
      {choices.map(({ id, label, wake }) => (
        <Fragment key={id}>
          {id === "indefinite" && <i className="ui-menu-line" />}
          <span className="ui-menu-item" data-snooze-choice={id}>
            {label}
            {wake && <span className="nsm-wake">{wake}</span>}
          </span>
        </Fragment>
      ))}
    </div>
  );
}
