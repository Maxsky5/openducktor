// A side chat: the session page of the sample task while its Builder runs all the tests. The
// visitor sends /side with a question. The side chat opens in a tab of the right panel, starts from
// the last turn that ended, and answers while the Builder works on. Mention in parent puts a chip of
// the side chat in the composer of the Builder. Sources: session-child-view.tsx and
// session-panel-tab-icon.tsx in packages/frontend/src/features/session-panels,
// composer-editor/composer-menu-rows.tsx in
// packages/frontend/src/components/features/agents/agent-chat,
// and use-chat-composer-slash-commands.ts in packages/frontend-core. The markup holds the last
// frame: both turns ended, and the draft holds the chip and the next message. A narrow stage shows
// one column at a time: the chat, the side chat, then the chat again.
import { Terminal } from "lucide-react";
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import type { KeyLabels } from "../../replicas/keys";
import { ChildSession } from "../../replicas/studio/ChildSession";
import { ChildTab } from "../../replicas/studio/ChildTab";
import { ComposerDraft } from "../../replicas/studio/Composer";
import { ComposerMenu } from "../../replicas/studio/ComposerMenu";
import { ComposerMenuRow } from "../../replicas/studio/ComposerMenuRow";
import { GitPanel } from "../../replicas/studio/GitPanel";
import { StudioWindow } from "../../replicas/studio/StudioWindow";
import { AgentText } from "../../replicas/transcript/AgentText";
import { SessionChip } from "../../replicas/transcript/SessionChip";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { FORK_BOUNDARY, TranscriptSeparator } from "../../replicas/transcript/TranscriptSeparator";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { Tooltip } from "../../replicas/ui/Tooltip";
import { signature } from "../../sample/sessions";
import {
  ALT,
  ANSWER,
  ASKED_TIME,
  CHILD,
  CHILD_CALLS,
  EARLIER,
  FILES,
  FOLLOW_UP,
  FRAME,
  MESSAGE,
  PARENT,
  PUSH,
  QUESTION,
  REBASE,
  RESULT,
  SLASH_COMMANDS,
  TESTS,
} from "./sample";

function SlashMenu(): ReactElement {
  return (
    <ComposerMenu label="Slash commands" name="slash" count={SLASH_COMMANDS.length}>
      {SLASH_COMMANDS.map((command, index) => (
        <ComposerMenuRow
          key={command.trigger}
          name={`/${command.trigger}`}
          icon={<Terminal />}
          badge={command.source}
          tone="slash"
          hint={command.hint}
          description={command.description}
          active={index === 0}
          match={command.trigger}
        />
      ))}
    </ComposerMenu>
  );
}

/** The reply of the turn that ended. The side chat starts from it, so both transcripts show it. */
function EarlierReply({ row }: { row: string }): ReactElement {
  return (
    <AgentText signature={signature(PARENT)} worked={EARLIER.worked} row={row}>
      {EARLIER.paragraphs.map((text) => (
        <Paragraph text={text} key={text} />
      ))}
    </AgentText>
  );
}

function SideChat({ keys }: { keys: KeyLabels }): ReactElement {
  return (
    <ChildSession kind="side_chat" session={CHILD} keys={keys}>
      <EarlierReply row="inherited" />
      <TranscriptSeparator label={FORK_BOUNDARY} />
      <UserMessage time={ASKED_TIME} row="question">
        {QUESTION}
      </UserMessage>
      <ToolRun calls={CHILD_CALLS} folded />
      <AgentText signature={signature(CHILD)} worked={ANSWER.worked} row="answer">
        {ANSWER.paragraphs.map((text) => (
          <Paragraph text={text} key={text} />
        ))}
      </AgentText>
    </ChildSession>
  );
}

export function SideChatView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame {...props} name="side-chat" alt={ALT}>
      <StudioWindow
        frame={FRAME}
        keys={props.keys}
        className="child-studio"
        tabs={<ChildTab runtime={CHILD.runtime} title={QUESTION} state="idle" />}
        panels={{
          diffs: <GitPanel files={FILES} ahead={1} />,
          child: <SideChat keys={props.keys} />,
        }}
        composer={{
          menu: <SlashMenu />,
          filled: true,
          children: (
            <ComposerDraft text={FOLLOW_UP}>
              <SessionChip runtime={CHILD.runtime} title={QUESTION} data-chip="" />
            </ComposerDraft>
          ),
        }}
        overlay={<Tooltip />}
      >
        <EarlierReply row="earlier" />
        <UserMessage time={MESSAGE.time} row="message">
          {MESSAGE.text}
        </UserMessage>
        <ToolRun calls={[REBASE, TESTS, PUSH]} folded />
        <AgentText signature={signature(PARENT)} worked={RESULT.worked} row="result">
          <Paragraph text={RESULT.text} />
        </AgentText>
      </StudioWindow>
    </SceneFrame>
  );
}
