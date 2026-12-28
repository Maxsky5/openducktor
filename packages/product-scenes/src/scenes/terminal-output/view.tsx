// The output of a terminal in a message. The Test action runs in the bottom panel, and one test
// fails. The visitor selects the error in the terminal and selects Add to chat. The rows go to the
// draft as a chip, the visitor adds a short message, and the agent fixes the test. The markup holds
// the last frame: the message with its chip, the reply, and the output of the failed run. Sources:
// terminal-viewport.tsx in packages/frontend/src/features/terminals, and
// agent-chat-terminal-excerpt-chip.tsx and agent-chat-composer-chip-markup.ts in
// packages/frontend/src/components/features/agents/agent-chat.
import { RotateCw, SquareTerminal } from "lucide-react";
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Replica } from "../../replicas/Replica";
import { Pointer } from "../../replicas/shell/Pointer";
import { BottomPanelFrame } from "../../replicas/studio/BottomPanel";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { PanelTab } from "../../replicas/studio/PanelTab";
import { PanelToggles } from "../../replicas/studio/PanelToggles";
import { RepoActions } from "../../replicas/studio/RepoActions";
import { SessionDetails, SessionHeader, TaskTitle } from "../../replicas/studio/SessionHeader";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { TerminalOutput } from "../../replicas/studio/TerminalOutput";
import { AgentText } from "../../replicas/transcript/AgentText";
import { ExcerptChip, excerptRows } from "../../replicas/transcript/ExcerptChip";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { signature } from "../../sample/sessions";
import { PROMPT, TERMINAL_ACTIONS } from "../../sample/terminal";
import {
  EXCERPT,
  FIRST_CALLS,
  FIRST_TURN,
  FIX_CALLS,
  FIX_TURN,
  OUTPUT,
  SESSION,
  TERMINAL,
} from "./sample";
import "./view.css";

/** The bottom panel with the terminal of the Test action. Restart shows while its command runs. */
function TestPanel(): ReactElement {
  return (
    <BottomPanelFrame
      className="tx-panel"
      tabs={
        <PanelTab id="test" label={TERMINAL} active>
          <SquareTerminal />
        </PanelTab>
      }
      end={
        <span className="tx-restart" hidden data-restart="">
          <RotateCw />
        </span>
      }
    >
      <TerminalOutput id="test" lines={OUTPUT} prompt={PROMPT} />
    </BottomPanelFrame>
  );
}

export function TerminalOutputView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="terminal-output"
      alt={`The session page of a task with the bottom panel open. The ${TERMINAL} terminal runs bun test, and the test closes search with Escape fails. The visitor drags over the lines of the error, and the Add to chat button shows at the top right of the terminal. The visitor selects it. The lines go to the message box as a green chip, ${TERMINAL} ${excerptRows(EXCERPT)}. The visitor types ${FIX_TURN.message} and selects Send. The agent reads and edits the search dialog, runs the tests, and replies that all 5 tests pass.`}
    >
      <Replica className="app-window tx-window" data-runtime={SESSION.runtime}>
        <SessionPane
          header={
            <SessionHeader title={<TaskTitle task="k3x9" />}>
              <SessionDetails />
              <RepoActions actions={TERMINAL_ACTIONS} />
              <PanelToggles bottom right={false} />
            </SessionHeader>
          }
          chat={
            <>
              <UserMessage time={FIRST_TURN.time} row="first-message">
                {FIRST_TURN.message}
              </UserMessage>
              <ToolRun calls={FIRST_CALLS} folded />
              <AgentText
                signature={signature(SESSION)}
                worked={FIRST_TURN.worked}
                row="first-reply"
              >
                <Paragraph text={FIRST_TURN.reply} />
              </AgentText>
              <UserMessage time={FIX_TURN.time} row="fix-message">
                <ExcerptChip excerpt={EXCERPT} /> {FIX_TURN.message}
              </UserMessage>
              <ToolRun calls={FIX_CALLS} folded />
              <AgentText signature={signature(SESSION)} worked={FIX_TURN.worked} row="fix-reply">
                <Paragraph text={FIX_TURN.reply} />
              </AgentText>
            </>
          }
          composer={
            <Composer session={SESSION} keys={props.keys}>
              <ComposerDraft>
                <ExcerptChip excerpt={EXCERPT} draft hidden data-draft-excerpt="" />
              </ComposerDraft>
            </Composer>
          }
          bottom={<TestPanel />}
        />
        <Pointer />
      </Replica>
    </SceneFrame>
  );
}
