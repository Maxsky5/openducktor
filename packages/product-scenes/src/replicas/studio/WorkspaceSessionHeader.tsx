// The top bar of a session outside a task in workspace-session-header.tsx: the title, the Session
// details button, the actions in the children, Archive with its menu, Open In, and the panel
// toggles.
import { Archive } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { OPEN_IN_TERMINAL } from "../../sample/worktree";
import { OpenInMenu } from "./OpenInMenu";
import { PanelToggles } from "./PanelToggles";
import { SessionDetails, SessionHeader, SplitAction } from "./SessionHeader";

type WorkspaceSessionHeaderProps = {
  title: string;
  /** The actions before Archive, such as the repository actions of a chat. */
  children?: ReactNode;
  /** The right panel is open. */
  right?: boolean;
};

export function WorkspaceSessionHeader({
  title,
  children,
  right = false,
}: WorkspaceSessionHeaderProps): ReactElement {
  return (
    <SessionHeader
      title={
        <span className="sh-name">
          <span>{title}</span>
        </span>
      }
    >
      <SessionDetails />
      {children}
      <SplitAction icon={Archive} label="Archive" />
      <OpenInMenu tool={OPEN_IN_TERMINAL} appIcon />
      <PanelToggles right={right} />
    </SessionHeader>
  );
}
