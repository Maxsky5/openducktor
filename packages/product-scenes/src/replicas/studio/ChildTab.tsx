// The tab of a side chat or of a subagent in the right panel, from PanelTabIcon of
// session-panel-tab-icon.tsx: the icon of its runtime with a status dot on its corner, and its
// title. child-session.ts opens the tab and changes the dot.
import type { ReactElement } from "react";
import type { RuntimeKind } from "../../sample/models";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import { PanelTab } from "./PanelTab";
import "./ChildTab.css";

/**
 * The states of a child session that the scenes show: childState of session-child-rows.ts. A side
 * chat that ended its turn is idle, and a subagent that ended its run is done.
 */
export type ChildState = "running" | "idle" | "done";

/** The scene hook of the tab, and of its view in the panel. */
export const CHILD_TAB = "child";

type ChildTabProps = { runtime: RuntimeKind; title: string; state: ChildState; active?: boolean };

export function ChildTab({ runtime, title, state, active = true }: ChildTabProps): ReactElement {
  return (
    <PanelTab id={CHILD_TAB} label={title} active={active}>
      <RuntimeIcon kind={runtime} />
      <i className="ct-dot" data-child-dot={state} />
    </PanelTab>
  );
}
