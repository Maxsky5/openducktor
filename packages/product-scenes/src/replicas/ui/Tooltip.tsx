// The tooltip of components/ui/tooltip.tsx on the bottom, the top, or the right side of its trigger.
// A scene shows it with tip.ts, which places it next to the trigger and inside the window.
import type { ReactElement } from "react";
import "./Tooltip.css";

export function Tooltip(): ReactElement {
  return (
    <span className="ui-tip" hidden data-tip="">
      <span data-tip-text="" />
      <i data-tip-arrow="" />
    </span>
  );
}
