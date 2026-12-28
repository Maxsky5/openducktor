// A session that continues in another runtime. The session plans on Codex, the visitor selects a
// Claude model in the model picker of the composer, the notice names the two models and what the
// send shares, and the next message moves the session. The transcript keeps the earlier turn and
// marks the handoff. The markup holds the last frame: both turns with the marker between them, and
// Claude in the composer, the reply, and the sidebar. Sources: agent-chat-runtime-handoff.tsx,
// use-handoff-model-picker.ts, and agent-chat-composer.tsx in
// packages/frontend/src/components/features/agents/agent-chat, and
// packages/frontend-core/src/sessions/send/runtime-handoff.ts.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { ModelPicker } from "../../replicas/models/ModelPicker";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { SessionWindow } from "../../replicas/studio/SessionWindow";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { AgentText } from "../../replicas/transcript/AgentText";
import { HandoffMarker, HandoffNotice } from "../../replicas/transcript/RuntimeHandoff";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { signature } from "../../sample/sessions";
import { BUILD_CALLS, BUILD_TURN, CLAUDE, CODEX, NAV, PLAN_TURN, TARGET, TITLE } from "./sample";
import "./view.css";

export function HandoffView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="handoff"
      alt="A workspace session, Make sync work offline, runs on Codex with GPT-6-Astra. Its first turn is done, and the reply describes a plan. The visitor opens the model picker in the composer, selects Claude in the rail, and selects the effort High of the model Lyra 3. The picker closes, and a notice above the composer shows Handoff pending, from GPT-6-Astra to Lyra 3. It says that sending can share earlier messages and some chat activity, and it has a Cancel button. The visitor types Build the queue and test it, and selects Send. The transcript keeps the earlier turn, and a line marks the handoff from Codex to Claude. The composer and the session in the sidebar show the Claude icon. Claude reads and edits the sync files, runs the tests, and replies that all 7 tests pass."
    >
      <SessionWindow
        nav={NAV}
        keys={props.keys}
        session={CLAUDE}
        pane="main"
        className="ho-window"
        dialog={null}
      >
        <SessionPane
          header={<WorkspaceSessionHeader title={TITLE} />}
          chat={
            <>
              {/* The earlier turn keeps the accent of its runtime, and it cannot fork any more. */}
              <div
                className="ho-turn"
                data-turn="plan"
                data-runtime={CODEX.runtime}
                data-earlier=""
              >
                <UserMessage time={PLAN_TURN.time} row="plan-message">
                  {PLAN_TURN.message}
                </UserMessage>
                <AgentText signature={signature(CODEX)} worked={PLAN_TURN.worked} row="plan-reply">
                  <p>{PLAN_TURN.reply}</p>
                </AgentText>
              </div>
              <HandoffMarker from={CODEX.runtime} to={CLAUDE.runtime} row="marker" />
              <UserMessage time={BUILD_TURN.time} row="build-message">
                {BUILD_TURN.message}
              </UserMessage>
              <ToolRun calls={BUILD_CALLS} folded />
              <AgentText signature={signature(CLAUDE)} worked={BUILD_TURN.worked} row="build-reply">
                <p>{BUILD_TURN.reply}</p>
              </AgentText>
            </>
          }
          composer={
            <Composer
              session={CLAUDE}
              keys={props.keys}
              goal={<HandoffNotice from={CODEX} to={CLAUDE} hidden />}
              menu={
                <ModelPicker
                  view={CODEX.runtime}
                  value={CODEX}
                  options={[CODEX]}
                  quickEffort={TARGET}
                  hidden
                />
              }
            >
              <ComposerDraft />
            </Composer>
          }
        />
      </SessionWindow>
    </SceneFrame>
  );
}
