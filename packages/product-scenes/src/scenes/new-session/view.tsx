// A new workspace session from the sidebar: the Kanban board with the open sidebar, the draft page
// of a new session, and the session that starts from its first message. The markup holds the
// draft with New worktree and the typed message, just before the visitor sends it: the frame that
// shows the most. The session page under it holds the startup card, the message, and the first
// calls of the agent, which the timeline shows later. The templates hold the menu of the arrow
// beside New task and the popovers of the options bar. Sources:
// packages/frontend/src/components/layout/sidebar/session-create-split-action.tsx,
// packages/frontend/src/pages/workspace-sessions, and packages/frontend/src/features/session-startup.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { Board } from "../../replicas/board/Board";
import { BoardHead } from "../../replicas/board/BoardHead";
import type { KeyLabels } from "../../replicas/keys";
import { CreateMenu } from "../../replicas/shell/CreateMenu";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { BranchPopover, LocationMenu } from "../../replicas/studio/DraftPopovers";
import { AddAction } from "../../replicas/studio/RepoActions";
import { DraftHeader, DraftStage } from "../../replicas/studio/SessionDraft";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { SessionWindow } from "../../replicas/studio/SessionWindow";
import { StartupCard } from "../../replicas/studio/StartupCard";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { WORKSPACE } from "../../sample/workspace";
import {
  BOARD,
  BRANCH_PLACEHOLDER,
  CALLS,
  ISSUE_IMPORT,
  LANES,
  MESSAGE,
  NAMED,
  NAV,
  type NewSessionTemplate,
  SENT_TIME,
  SESSION,
  STEPS,
  TARGET,
} from "./sample";
import "./view.css";

function NewSessionStock({ keys }: { keys: KeyLabels }): ReactElement {
  return (
    <>
      <Stock name={"menu" satisfies NewSessionTemplate}>
        <CreateMenu importLabel={ISSUE_IMPORT} keys={keys} />
      </Stock>
      <Stock name={"location" satisfies NewSessionTemplate}>
        <LocationMenu selected="local_repo_root" />
      </Stock>
      <Stock name={"branch" satisfies NewSessionTemplate}>
        <BranchPopover placeholder={BRANCH_PLACEHOLDER} />
      </Stock>
    </>
  );
}

export function NewSessionView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="new-session"
      alt={`The Kanban board with the open sidebar. The visitor opens the arrow beside New task and selects New session. The draft page opens with the heading Start a new session in fieldnotes, and the sidebar shows the draft New session with the Draft badge at the top of Recent. Under the composer, the visitor opens the work location menu and selects New worktree. Auto branch shows next to it, with the target branch ${TARGET} and No role on the right. The visitor opens Auto branch: on the New branch tab, the Branch name is empty, and the hint says Leave empty to name from your first message. The visitor types the first message: ${MESSAGE} The draft in the sidebar takes the message as its title. The visitor sends the message. The composer moves to the bottom, and the transcript shows the message and the startup card Starting session, which names the running step. The draft moves to Running with the Starting badge. The visitor opens the card, which shows four steps. The step Generate branch name and session title completes, and the visitor opens it: the naming model named the branch ${NAMED.branch}. Then Create workspace worktree completes, and the session takes the title ${NAMED.title} in the top bar and in the sidebar. Start session and Send first message complete, and the card folds to Session ready, 4/4. The actions of the top bar show. The sidebar row loses its Starting badge. The agent runs two shell commands, and the context meter shows its use.`}
      stock={<NewSessionStock keys={props.keys} />}
    >
      <SessionWindow
        nav={NAV}
        keys={props.keys}
        session={SESSION}
        pane="main"
        className="ns-window"
        dialog={null}
      >
        <div className="page-pane" hidden data-page="board">
          <BoardHead />
          <Board board={BOARD} lanes={LANES} />
        </div>
        <SessionPane
          className="sd-page"
          data-page="session"
          data-draft=""
          header={
            <>
              <div data-header="draft">
                <DraftHeader workspace={WORKSPACE} message={MESSAGE} />
              </div>
              <div hidden data-header="session">
                <WorkspaceSessionHeader title={NAMED.title}>
                  <AddAction />
                </WorkspaceSessionHeader>
              </div>
            </>
          }
          chat={
            <>
              <StartupCard steps={STEPS} hidden />
              <UserMessage time={SENT_TIME} row="message">
                {MESSAGE}
              </UserMessage>
              <ToolRun calls={CALLS} hidden />
            </>
          }
          composer={
            <DraftStage workspace={WORKSPACE} location="local_worktree" target={TARGET}>
              <Composer session={SESSION} keys={props.keys} filled meter={false}>
                <ComposerDraft text={MESSAGE} />
              </Composer>
            </DraftStage>
          }
        />
      </SessionWindow>
    </SceneFrame>
  );
}
