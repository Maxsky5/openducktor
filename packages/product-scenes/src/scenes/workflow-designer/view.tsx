// The Workflow designer changes a workflow live in the editor: the element list, the canvas with
// its readiness line, and the right panel with the chat of the agent. Sources: workflow-editor.tsx,
// chat/workflow-editor-layout.tsx, and chat/workflow-designer-chat.tsx of
// packages/frontend/src/features/workflows/editor, and the tool cards of designer-tool-call.ts in
// packages/frontend-core. The markup holds the last frame: version 2 is published with the security
// review, and the toast of the publication shows.
import type { CSSProperties, ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import type { KeyLabels } from "../../replicas/keys";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Pointer } from "../../replicas/shell/Pointer";
import { SuccessToast } from "../../replicas/shell/Toast";
import { ToastStack } from "../../replicas/shell/ToastStack";
import { ChatColumn } from "../../replicas/studio/ChatColumn";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { DRAFT_TEXT } from "../../replicas/studio/SessionDraft";
import { StartupCard } from "../../replicas/studio/StartupCard";
import { AgentText } from "../../replicas/transcript/AgentText";
import { Thread } from "../../replicas/transcript/Thread";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { WorkflowCard } from "../../replicas/transcript/WorkflowCard";
import { DesignerIntro, DesignerPanel } from "../../replicas/workflows/DesignerPanel";
import { publishedToast } from "../../replicas/workflows/text";
import { fitViewport } from "../../replicas/workflows/viewport";
import { PublishDialog } from "../../replicas/workflows/WorkflowDialogs";
import { WorkflowEditor } from "../../replicas/workflows/WorkflowEditor";
import { signature } from "../../sample/sessions";
import { studioNav } from "../../sample/studio-nav";
import { WORKSPACE } from "../../sample/workspace";
import {
  ANSWER,
  BUTTONS,
  CANVAS_SIZE,
  EDITS,
  ENTRY,
  FRAMES,
  ISSUE_TYPES,
  LINES,
  MESSAGE,
  MOVABLE_TASKS,
  NEW_STATE,
  OUTLINE_TRANSITIONS,
  READ_CALL,
  READINESS,
  ROLES,
  SENT_TIME,
  SESSION,
  STARTUP_STEPS,
  STATE_LIST,
  STEPS,
  TEST_CALL,
  WORKED,
  WORKFLOW,
} from "./sample";
import "./view.css";

const NEXT = WORKFLOW.version + 1;

/** The flow units that the fit of a narrow canvas moves the workflow to the right. */
const DETOUR_ROOM = 40;

/** The last frame: the turn ended, and the session of the designer is at the top of Recent. */
const NAV = studioNav({ ...ENTRY, time: "now" });

/**
 * The viewport of the canvas in each layout of the stage, which view.css gives to the canvas: the
 * fit of the whole new workflow, so the workflow of the start has room to grow. The canvas keeps
 * it for the whole scene, as the editor keeps its viewport when an agent changes the draft. On a
 * narrow canvas, the fit leaves room at the left for the detour of Builder done.
 */
function layoutFits(): CSSProperties &
  Record<`--${"wide" | "tablet" | "phone"}-${"x" | "y" | "zoom"}`, number> {
  const { content } = FRAMES.routed;
  const wide = fitViewport(content, CANVAS_SIZE.wide);
  const narrow = { ...content, x: content.x - DETOUR_ROOM };
  const tablet = fitViewport(narrow, CANVAS_SIZE.tablet);
  const phone = fitViewport(narrow, CANVAS_SIZE.phone);
  return {
    "--wide-x": wide.x,
    "--wide-y": wide.y,
    "--wide-zoom": wide.zoom,
    "--tablet-x": tablet.x,
    "--tablet-y": tablet.y,
    "--tablet-zoom": tablet.zoom,
    "--phone-x": phone.x,
    "--phone-y": phone.y,
    "--phone-zoom": phone.zoom,
  };
}

/** The turn: the message, the read, the edits of the draft, the test, and the answer. */
function DesignerThread(): ReactElement {
  return (
    <Thread>
      <StartupCard steps={STARTUP_STEPS} ready />
      <UserMessage time={SENT_TIME} row="message">
        {MESSAGE}
      </UserMessage>
      <ToolRun calls={[READ_CALL]} folded />
      {Object.values(EDITS).map(({ id, ...edit }) => (
        <WorkflowCard {...edit} row={id} key={id} />
      ))}
      <ToolRun calls={[TEST_CALL]} folded />
      <AgentText signature={signature(SESSION)} worked={WORKED} row="answer">
        <p>{ANSWER}</p>
      </AgentText>
    </Thread>
  );
}

function DesignerChat({ keys }: { keys: KeyLabels }): ReactElement {
  return (
    <DesignerPanel session={MESSAGE}>
      <ChatColumn>
        <div className="wfds-thread">
          <DesignerThread />
          <DesignerIntro hidden />
        </div>
        <Composer session={SESSION} keys={keys}>
          <span className="when-starting">{DRAFT_TEXT.starting}</span>
          <ComposerDraft />
        </Composer>
      </ChatColumn>
    </DesignerPanel>
  );
}

export function WorkflowDesignerView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="workflow-designer"
      alt={`The workflow editor of the custom workflow ${WORKFLOW.name}, version ${WORKFLOW.version}, published. The canvas shows the states Backlog, In progress, Human review, and Done, linked by transitions. The right panel shows a new chat with the Workflow designer. The visitor types: ${MESSAGE} The agent reads the workflow and changes the draft while the editor shows each change. With Edit States, the box ${NEW_STATE.label} lands between In progress and Human review, the transition Builder done goes around it, and the line under the canvas says 1 to check. With Create Role and Edit Steps, the role Security reviewer joins the element list. With Edit Transitions, Builder done goes to ${NEW_STATE.label}, Review passed goes on to Human review, and Review failed goes back to In progress. The counts of the element list go up, and the line under the canvas says Ready to publish. The agent simulates a task and answers that a failed review now sends the task back to the Builder. The visitor clicks Publish and confirms in the Publish the draft dialog. The status shows Version ${NEXT}, Published, and a toast says Published version ${NEXT}.`}
    >
      <AppWindow
        chrome={{ sidebar: "collapsed", nav: { scope: "current", entries: NAV } }}
        keys={props.keys}
        className="wfds-window"
        style={layoutFits()}
        data-runtime={SESSION.runtime}
        data-keep-pointer=""
        overlay={
          <>
            <PublishDialog version={NEXT} repository={WORKSPACE} tasks={MOVABLE_TASKS} />
            <ToastStack>
              <SuccessToast {...publishedToast(NEXT)} />
            </ToastStack>
            <Pointer />
          </>
        }
      >
        <WorkflowEditor
          header={{ workflow: WORKFLOW.name, version: NEXT, draft: false, canUndo: false }}
          outline={{
            states: STATE_LIST,
            transitions: OUTLINE_TRANSITIONS,
            buttons: BUTTONS,
            roles: ROLES,
            steps: STEPS,
            issueTypes: ISSUE_TYPES,
          }}
          canvas={{ states: STATE_LIST, lines: LINES, frame: FRAMES.routed }}
          problems={READINESS.published}
          details={null}
          detailsOpen={false}
          side={<DesignerChat keys={props.keys} />}
        />
      </AppWindow>
    </SceneFrame>
  );
}
