// A file beside the chat. The visitor selects a file link in the reply of the agent, and the file
// opens in a tab of the right panel. The visitor changes one line, the tab marks the unsaved
// changes, and the visitor saves with the keyboard. Then a right-click on the link opens the menu of
// the file. The markup holds the last frame: the saved file in its tab, and the open menu. A phone
// stage shows one panel at a time, so the file covers the chat until Back to workspace. Sources:
// packages/frontend/src/features/file-tabs, features/file-actions, and features/session-panels, and
// task-execution-file-preview.tsx in packages/frontend/src/components/features/agents.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Replica } from "../../replicas/Replica";
import { Pointer } from "../../replicas/shell/Pointer";
import { Composer } from "../../replicas/studio/Composer";
import { FILE_MANAGERS, FileMenu } from "../../replicas/studio/FileMenu";
import { FileTab } from "../../replicas/studio/FileTab";
import { FileView } from "../../replicas/studio/FileView";
import { GitPanel } from "../../replicas/studio/GitPanel";
import { PanelTabs } from "../../replicas/studio/PanelTabs";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { AgentText } from "../../replicas/transcript/AgentText";
import { FileLink } from "../../replicas/transcript/FileLink";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Button } from "../../replicas/ui/Button";
import { Keystrokes } from "../../replicas/ui/Keystrokes";
import { keyPlatform } from "../../replicas/keys";
import { signature } from "../../sample/sessions";
import { OPEN_IN_DEFAULT } from "../../sample/worktree";
import {
  BRANCHES,
  CALLS,
  CHANGES,
  DIALOG_LINES,
  DIALOG_PATH,
  EDIT,
  LAST_ITEM,
  REPLY,
  SESSION,
  TITLE,
  TOOLBAR_PATH,
  TURN,
} from "./sample";
import "./view.css";

/** The right panel: the tool tabs of a workspace session, then the tab of the file. */
function RightPanel(): ReactElement {
  return (
    <>
      <PanelTabs
        artifacts={false}
        start={
          <Button variant="ghost" size="xs" className="ft-back" data-back="">
            Back to workspace
          </Button>
        }
      >
        <FileTab id="file" path={DIALOG_PATH} active />
      </PanelTabs>
      <div data-panel-body="">
        <div className="ft-tab-view" hidden data-tab-view="diffs">
          <GitPanel files={CHANGES} ahead={0} branches={BRANCHES} detect={false} />
        </div>
        <div className="ft-tab-view" data-tab-view="file">
          <FileView path={DIALOG_PATH} lines={DIALOG_LINES} edit={EDIT} />
        </div>
      </div>
    </>
  );
}

export function FileTabsView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="file-tabs"
      alt={`A workspace session, ${TITLE}, after its first turn. The right panel shows the changed files in the Diffs tab. The reply of the agent links two files. The visitor selects search-dialog.tsx, and the file opens in a new tab of the right panel, beside the chat. The visitor clicks in line ${EDIT.line} and changes the placeholder of the search field from Search to Search notes. The tab and the header of the file show a dot for the unsaved changes. The visitor presses ${props.keys.modifier} S, and the dots go. Then the visitor right-clicks the file link in the chat. A menu opens with Open in ${OPEN_IN_DEFAULT.label}, Open with, Open with default app, Reveal in ${FILE_MANAGERS[keyPlatform(props.keys)]}, Download, Copy file name, Copy relative path, and Copy full path.`}
    >
      <Replica
        className="app-window ft-window"
        data-runtime={SESSION.runtime}
        data-save-modifier={props.keys.modifier}
      >
        <SessionPane
          header={<WorkspaceSessionHeader title={TITLE} right />}
          chat={
            <>
              <UserMessage time={TURN.time} row="message">
                {TURN.message}
              </UserMessage>
              <ToolRun calls={CALLS} folded />
              <AgentText signature={signature(SESSION)} worked={TURN.worked} row="reply">
                <p>
                  <FileLink path={DIALOG_PATH} /> {REPLY.before} <FileLink path={TOOLBAR_PATH} />{" "}
                  {REPLY.after}
                </p>
              </AgentText>
            </>
          }
          composer={<Composer session={SESSION} keys={props.keys} />}
          panel={<RightPanel />}
        />
        <FileMenu editor={OPEN_IN_DEFAULT.label} keys={props.keys} active={LAST_ITEM} />
        <Keystrokes />
        <Pointer />
      </Replica>
    </SceneFrame>
  );
}
