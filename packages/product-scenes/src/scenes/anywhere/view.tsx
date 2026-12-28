// One session on the computer and on the phone at the same time. The desktop app shows the session
// page of the Builder with the open sidebar, and the mobile app shows the same session. The host
// sends each change to both, so the request, the reply of the visitor, and the work of the agent
// show on both at once. The parts are the replicas of the session page and of the mobile app. The
// markup holds the last frame: the Builder answered the message from the phone. A phone stage
// shows only the phone.
import { Zap } from "lucide-react";
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { PermissionCard } from "../../replicas/mobile/PermissionCard";
import { PhoneFrame } from "../../replicas/mobile/PhoneFrame";
import { SessionScreen } from "../../replicas/mobile/SessionScreen";
import { ToolRun as PhoneToolRun } from "../../replicas/mobile/ToolRun";
import { Touch } from "../../replicas/mobile/Touch";
import { AgentMessage, TurnSeparator } from "../../replicas/mobile/TranscriptRows";
import { WorkflowToolCard } from "../../replicas/mobile/WorkflowToolCard";
import { UserMessageRow } from "../../replicas/mobile/UserMessageRow";
import { Replica } from "../../replicas/Replica";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Composer } from "../../replicas/studio/Composer";
import { PanelToggles } from "../../replicas/studio/PanelToggles";
import { SessionHeader, SplitAction, TaskTitle } from "../../replicas/studio/SessionHeader";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { WorkflowRail } from "../../replicas/studio/WorkflowRail";
import { AgentText } from "../../replicas/transcript/AgentText";
import { ApprovalCard } from "../../replicas/transcript/ApprovalCard";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { WorkflowCard } from "../../replicas/transcript/WorkflowCard";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { BUILD_KICKOFF_TIME, BUILDER_PLAN, BUILDER_REQUEST } from "../../sample/mobile";
import { signature } from "../../sample/sessions";
import { KICKOFF } from "../../sample/studio";
import { TASKS } from "../../sample/tasks";
import { WAITING } from "../../replicas/vocabulary";
import {
  ACTIONS,
  CALLS,
  COMPLETED,
  desktopTime,
  MESSAGE,
  NAV,
  PHONE_RAIL,
  PHONE_RUNS,
  PHONE_TOOLS,
  REPLIES,
  SESSION,
  TONES,
} from "./sample";
import "./view.css";

/** The name of the approval template of the desktop session. */
export type AnywhereTemplate = "approval";

/** The time of the last turn, which starts with the message from the phone. */
const WORKED = "18s";

/** The transcript of the desktop session. */
function DesktopRows(): ReactElement {
  return (
    <>
      <UserMessage time={desktopTime(BUILD_KICKOFF_TIME)} row="kickoff">
        {KICKOFF.build}
      </UserMessage>
      <ToolRun calls={CALLS.lookups} folded />
      <AgentText row="plan">
        <Paragraph text={BUILDER_PLAN} />
      </AgentText>
      <AgentText row="ready">
        <Paragraph text={REPLIES.ready} />
      </AgentText>
      <ToolRun calls={CALLS.tests} folded />
      <WorkflowCard
        {...COMPLETED}
        time={desktopTime(COMPLETED.time)}
        icon="workflow"
        row="completed"
      />
      <AgentText row="passed" signature={signature(SESSION)} worked="3m12s">
        <Paragraph text={REPLIES.passed} />
      </AgentText>
      <UserMessage time={desktopTime(MESSAGE.time)} row="message">
        {MESSAGE.text}
      </UserMessage>
      <ToolRun calls={CALLS.fix} folded />
      <AgentText row="fixed">
        <Paragraph text={REPLIES.fixed} />
      </AgentText>
      <ToolRun calls={CALLS.retests} folded />
      <AgentText row="answer" signature={signature(SESSION)} worked={WORKED}>
        <Paragraph text={REPLIES.answer} />
      </AgentText>
    </>
  );
}

/** The same transcript in the mobile app. */
function PhoneRows(): ReactElement {
  return (
    <>
      <UserMessageRow text={KICKOFF.build} time={BUILD_KICKOFF_TIME} />
      <PhoneToolRun tools={PHONE_TOOLS} calls={PHONE_RUNS.lookups} row="lookups" folded />
      <AgentMessage paragraphs={[BUILDER_PLAN]} />
      <AgentMessage paragraphs={[REPLIES.ready]} />
      <PhoneToolRun tools={PHONE_TOOLS} calls={PHONE_RUNS.tests} row="tests" folded />
      <WorkflowToolCard {...COMPLETED} phase="completed" row="completed" />
      <TurnSeparator worked="3m12s" row="passed-worked" />
      <AgentMessage paragraphs={[REPLIES.passed]} footer={SESSION} row="passed" />
      <UserMessageRow text={MESSAGE.text} time={MESSAGE.time} row="message" />
      <PhoneToolRun tools={PHONE_TOOLS} calls={PHONE_RUNS.fix} row="fix" folded />
      <AgentMessage paragraphs={[REPLIES.fixed]} row="fixed" />
      <PhoneToolRun tools={PHONE_TOOLS} calls={PHONE_RUNS.retests} row="retests" folded />
      <TurnSeparator worked={WORKED} row="answer-worked" />
      <AgentMessage paragraphs={[REPLIES.answer]} footer={SESSION} row="answer" />
    </>
  );
}

export function AnywhereView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="anywhere"
      alt={`The desktop app and a phone with the OpenDucktor mobile app show the same Builder session of the task "${TASKS.k3x9.title}". The Builder asks for a permission: Approval required, Codex wants to run a shell command, ${BUILDER_REQUEST.command}. The request shows on the computer and on the phone at the same time, and the sidebar of the computer moves the session to Needs you. The user taps Approve once on the phone. The request goes from both screens, the session moves to Running, and both show the test run and its result: 5 tests pass. Then the user types a message on the phone: ${MESSAGE.text} The message shows on the computer too. The Builder edits two files, runs the tests again, and answers on both screens: 7 tests pass.`}
      stock={
        <Stock name={"approval" satisfies AnywhereTemplate}>
          <ApprovalCard
            summary={BUILDER_REQUEST.summary ?? ""}
            command={BUILDER_REQUEST.command ?? ""}
          />
        </Stock>
      }
    >
      <Replica className="any-stage">
        <AppWindow
          nested
          chrome={{
            sidebar: "full",
            nav: { scope: "current", entries: NAV },
            version: null,
          }}
          keys={props.keys}
          className="any-window"
          data-desktop=""
        >
          <SessionPane
            data-runtime={SESSION.runtime}
            header={
              <SessionHeader title={<TaskTitle task="k3x9" />}>
                <SplitAction icon={Zap} label={ACTIONS.review} quickAction />
                <PanelToggles right={false} />
              </SessionHeader>
            }
            rail={<WorkflowRail tones={TONES.idle} selected="build" />}
            chat={<DesktopRows />}
            stack={null}
            composer={
              <Composer session={SESSION} keys={props.keys}>
                <span className="when-waiting" data-waiting="">
                  {WAITING.approval}
                </span>
              </Composer>
            }
          />
        </AppWindow>
        <div className="any-phone">
          <PhoneFrame overlay={<Touch />}>
            <SessionScreen
              id="session"
              title={TASKS.k3x9.title}
              session={SESSION}
              steps={PHONE_RAIL.idle}
              role="build"
              activity="idle"
              rows={<PhoneRows />}
              pending={<PermissionCard request={BUILDER_REQUEST} hidden />}
            />
          </PhoneFrame>
        </div>
      </Replica>
    </SceneFrame>
  );
}
