// The session page of a task: the top bar over the full width, the workflow rail above the chat
// column, the right panel with its tabs, and an optional bottom panel. Sources:
// pages/agents/shell/agents-page-layout.tsx, agent-studio-header.tsx, and
// features/session-panels in packages/frontend/src. The sidebar is collapsed, so the session has
// room, and it groups the sessions by task. The History icon of the product is RotateCcwClock in
// Lucide 1.
import { RotateCcwClock, Zap } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { OPEN_IN_TERMINAL } from "../../sample/worktree";
import { classes } from "../classes";
import type { KeyLabels } from "../keys";
import { AppWindow } from "../shell/AppWindow";
import { Pointer } from "../shell/Pointer";
import { Thread } from "../transcript/Thread";
import { ResizeHandle } from "../ui/ResizeHandle";
import { WAITING } from "../vocabulary";
import { ChatColumn } from "./ChatColumn";
import { Composer } from "./Composer";
import type { PanelId, StudioFrame } from "./model";
import { OpenInMenu } from "./OpenInMenu";
import { PanelTabs } from "./PanelTabs";
import { PanelToggles } from "./PanelToggles";
import { RepoActions } from "./RepoActions";
import { SessionDetails, SessionHeader, SplitAction, TaskTitle } from "./SessionHeader";
import { WorkflowRail } from "./WorkflowRail";
import "./StudioWindow.css";

type StudioWindowProps = {
  /** The window state of the frame that the markup holds. */
  frame: StudioFrame;
  /** The keys of the platform, which the composer names. */
  keys: KeyLabels;
  /** The rows of the transcript. */
  children?: ReactNode;
  /** The pull request link of the top bar. */
  pr?: ReactNode;
  /** The Open In group of the top bar. The default opens the worktree in Terminal. */
  openIn?: ReactNode;
  /**
   * More tabs of the right panel after its tool tabs, such as a side chat. The strip then scrolls
   * to its end when the tabs overflow it.
   */
  tabs?: ReactNode;
  /** The view of each tab of the right panel. The view of `frame.panel` shows. */
  panels?: Partial<Record<PanelId, ReactNode>>;
  /** The bottom panel. When it is present, the bottom panel toggle is pressed. */
  bottom?: ReactNode;
  /** The parts over the window, under the pointer, such as a dialog. */
  overlay?: ReactNode;
  /** The parts of the composer that a scene adds, such as the goal row or a draft. */
  composer?: Omit<ComponentProps<typeof Composer>, "session" | "keys">;
  className?: string;
};

function StudioHeader({
  frame,
  pr,
  openIn,
  bottom,
}: Pick<StudioWindowProps, "frame" | "pr" | "openIn"> & { bottom: boolean }): ReactElement {
  return (
    <SessionHeader title={<TaskTitle task="k3x9" />}>
      {pr}
      <SessionDetails />
      <RepoActions />
      <span className="sh-icon sh-hide-narrow">
        <RotateCcwClock />
      </span>
      <SplitAction icon={Zap} label={frame.action} disabled={frame.actionDisabled} quickAction />
      {openIn ?? <OpenInMenu tool={OPEN_IN_TERMINAL} appIcon />}
      <PanelToggles bottom={bottom} />
    </SessionHeader>
  );
}

export function StudioWindow({
  frame,
  keys,
  children,
  pr,
  openIn,
  tabs,
  panels = {},
  bottom,
  overlay,
  composer,
  className,
}: StudioWindowProps): ReactElement {
  return (
    <AppWindow
      chrome={{ sidebar: "collapsed", nav: { scope: "current", entries: frame.nav } }}
      className={classes("studio", className)}
      data-studio
      data-runtime={frame.session.runtime}
      data-focus={frame.focus}
      data-panel-size={frame.panelSize}
      overlay={
        <>
          {overlay}
          <Pointer />
        </>
      }
    >
      <StudioHeader frame={frame} pr={pr} openIn={openIn} bottom={bottom !== undefined} />
      <div className="st-area">
        <div className="st-body">
          <div className="st-main" data-studio-main="">
            <WorkflowRail tones={frame.tones} selected={frame.selected} />
            <ChatColumn>
              <Thread>{children}</Thread>
              <div className="st-stack" data-stack="" />
              <Composer {...composer} session={frame.session} keys={keys}>
                {composer?.children ?? (
                  <span className="when-waiting" data-waiting="">
                    {WAITING.question}
                  </span>
                )}
              </Composer>
            </ChatColumn>
          </div>
          <ResizeHandle orientation="vertical" className="st-handle" />
          <div className="st-panel">
            <PanelTabs
              active={frame.panel}
              checks={{ hidden: !frame.checksTab }}
              fadeStart={tabs !== undefined}
              showEnd={tabs !== undefined}
            >
              {tabs}
            </PanelTabs>
            <div className="st-panel-body" data-panel-body="">
              {Object.entries(panels).map(([id, view]) => (
                <div className="st-view" data-tab-view={id} hidden={id !== frame.panel} key={id}>
                  {view}
                </div>
              ))}
            </div>
          </div>
        </div>
        {bottom}
      </div>
    </AppWindow>
  );
}
