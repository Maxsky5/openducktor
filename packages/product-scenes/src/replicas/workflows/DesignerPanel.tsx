// The right panel of the workflow editor on its Chat tab: SidePanel of workflow-editor-layout.tsx
// and workflow-designer-chat.tsx in packages/frontend/src/features/workflows/editor/chat. The strip
// holds the Chat and Details tabs, the switcher of the Workflow designer sessions, and New chat,
// which is off while a new chat is open. The children hold the chat. A new chat shows
// DesignerIntro until the first message. designer-panel.ts opens the session of that message.
import { ChevronDown, Info, MessageCirclePlus, MessagesSquare, Workflow } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { flag } from "../flag";
import { DESIGNER_TEXT } from "./designer-text";
import "../studio/PanelTab.css";
import "./DesignerPanel.css";

type DesignerPanelProps = {
  /** The title of the open session. Without one, a new chat is open. */
  session?: string;
  children?: ReactNode;
};

export function DesignerPanel({ session, children }: DesignerPanelProps): ReactElement {
  return (
    <div className="wdp" data-designer-panel="">
      <div className="wdp-strip">
        <span className="ptab wdp-tab" data-active="">
          <span className="ptab-icon">
            <MessagesSquare />
          </span>
          {DESIGNER_TEXT.chat}
        </span>
        <span className="ptab wdp-tab">
          <span className="ptab-icon">
            <Info />
          </span>
          {DESIGNER_TEXT.details}
        </span>
        <span className="wdp-sessions">
          <span className="wdp-switcher">
            <span className="wdp-title" data-designer-session="">
              {session ?? DESIGNER_TEXT.newChat}
            </span>
            <ChevronDown />
          </span>
          <span
            className="wdp-new"
            data-disabled={flag(session === undefined)}
            data-designer-new=""
          >
            <MessageCirclePlus />
          </span>
        </span>
      </div>
      {children}
    </div>
  );
}

/** The words of a new chat, in the middle of the space over the composer. */
export function DesignerIntro({ hidden = false }: { hidden?: boolean }): ReactElement {
  return (
    <div className="wdp-intro" hidden={hidden} data-designer-intro="">
      <Workflow />
      <b>{DESIGNER_TEXT.role}</b>
      <p>{DESIGNER_TEXT.hint}</p>
    </div>
  );
}
