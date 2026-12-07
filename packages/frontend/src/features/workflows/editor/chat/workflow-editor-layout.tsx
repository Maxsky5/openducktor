import { Info, MessagesSquare } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { Outlet } from "react-router";
import { PanelTab, PanelTabsList } from "@/components/ui/panel-tabs";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePanelPresence } from "@/features/session-panels/panel-presence";
import {
  SessionPanelSplit,
  type SessionPanelSplitSizes,
} from "@/features/session-panels/session-panel-split";
import { EditorPanelToggle, useEditorPanelCommands } from "./editor-panel-toggles";
import { useEditorChat } from "./editor-chat-store";
import { EDITOR_CHAT_ATTRIBUTE, EditorSidePanelContext } from "./editor-side-panel-context";
import { WorkflowDesignerChat } from "./workflow-designer-chat";

/**
 * The full-width header: the open editor fills its slot, and the toggle of the right panel sits at
 * its right edge, above that panel.
 */
function LayoutHeader({
  onHeaderSlot,
}: {
  onHeaderSlot: (element: HTMLDivElement | null) => void;
}): ReactElement {
  return (
    <header className="electron-titlebar-safe-area flex h-14 shrink-0 items-center gap-3 border-b border-border bg-sidebar px-3">
      {/* The editor class gives the header the colors of the editor. */}
      <div
        ref={onHeaderSlot}
        className="workflow-editor @container/editor-header flex min-w-0 flex-1 items-center gap-3"
      />
      <TooltipProvider>
        <EditorPanelToggle panel="right" />
      </TooltipProvider>
    </header>
  );
}

/**
 * The right panel: the Workflow designer chat, and the details of the selection, which the open
 * editor shows in `detailsSlot`. One strip holds its two tabs, which look like the session panel
 * tabs and always stay, and the session controls of the chat. The chat stays mounted on the
 * Details tab, so a running reply, an approval, and the unsent message stay.
 */
function SidePanel({
  isShown,
  onDetailsSlot,
}: {
  /** False while the panel is closed. The panel stays mounted, so the chat keeps its state. */
  isShown: boolean;
  onDetailsSlot: (element: HTMLDivElement | null) => void;
}): ReactElement {
  const tab = useEditorChat((state) => state.tab);
  const showTab = useEditorChat((state) => state.showTab);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  return (
    <aside aria-label="Chat and details" className="flex h-full min-h-0 flex-col bg-sidebar">
      <Tabs
        value={tab}
        onValueChange={(value) => showTab(value === "details" ? "details" : "chat")}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-1">
          <PanelTabsList label="Right panel tabs">
            <PanelTab value="chat" isSelected={tab === "chat"} icon={<MessagesSquare />}>
              Chat
            </PanelTab>
            <PanelTab value="details" isSelected={tab === "details"} icon={<Info />}>
              Details
            </PanelTab>
          </PanelTabsList>
          <div ref={setToolbarSlot} className="flex min-w-0 flex-1 items-center justify-end" />
        </div>
        <TabsContent
          forceMount
          value="chat"
          hidden={tab !== "chat"}
          {...{ [EDITOR_CHAT_ATTRIBUTE]: "" }}
          className="min-h-0 flex-1"
        >
          <WorkflowDesignerChat isShown={isShown && tab === "chat"} toolbarSlot={toolbarSlot} />
        </TabsContent>
        <TabsContent
          forceMount
          value="details"
          hidden={tab !== "details"}
          ref={onDetailsSlot}
          className="min-h-0 flex-1"
        />
      </Tabs>
    </aside>
  );
}

/** The right panel starts at about 30 percent of the editor width, as wide as a session panel. */
const RIGHT_PANEL_SIZES: SessionPanelSplitSizes = {
  main: 70,
  mainMin: "480px",
  panel: 30,
  panelMin: "340px",
  panelMax: "720px",
};

const RIGHT_PANEL_IDS = {
  group: "workflow-editor-layout",
  main: "workflow-editor-main",
  panel: "workflow-editor-side-panel",
};

/**
 * The layout of every editor route: a full-width header over the editor and the right panel, as
 * the session page has. The right panel slides in and out as the session panels do, and it stays
 * mounted while it is hidden or the user opens another workflow or version, so the chat session
 * stays live. While the panel is closed, the editor shows the details of the selection itself.
 */
export function WorkflowEditorLayout(): ReactElement {
  useEditorPanelCommands();
  const open = useEditorChat((state) => state.open);
  const closePanel = useEditorChat((state) => state.closePanel);
  const { presence, settle } = usePanelPresence(open);
  const [detailsSlot, setDetailsSlot] = useState<HTMLElement | null>(null);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  // The details move into the panel when it starts to open, and back after it has closed.
  const slots = useMemo(
    () => ({ detailsSlot: presence === "closed" ? null : detailsSlot, headerSlot }),
    [presence, detailsSlot, headerSlot],
  );
  const model = useMemo(
    () => ({ presence, onSettled: settle, onCollapsed: closePanel }),
    [presence, settle, closePanel],
  );
  return (
    <EditorSidePanelContext value={slots}>
      <div className="flex h-full min-h-0 flex-col">
        <LayoutHeader onHeaderSlot={setHeaderSlot} />
        <SessionPanelSplit
          ids={RIGHT_PANEL_IDS}
          model={model}
          direction="horizontal"
          sizes={RIGHT_PANEL_SIZES}
          keepPanelMounted
          separatorLabel="Resize the right panel"
          className="min-h-0 flex-1"
          mainClassName="h-full min-h-0"
          main={<Outlet />}
          panel={<SidePanel isShown={open} onDetailsSlot={setDetailsSlot} />}
        />
      </div>
    </EditorSidePanelContext>
  );
}
