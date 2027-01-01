// Delegation: the session page of the sample task, whose Builder runs on Codex. The visitor mentions
// a Claude model with @ and asks for a review. The Builder starts a subagent on Claude, and its card
// shows in the transcript while the Builder works on. The card opens the session of the subagent in
// a tab of the right panel. Sources: composer-editor/composer-menu-rows.tsx,
// agent-chat-model-mention.tsx, subagent-message.tsx, and subagent-preview.tsx in
// packages/frontend/src/components/features/agents/agent-chat, and session-child-view.tsx in
// packages/frontend/src/features/session-panels. The markup holds the last frame: the turn of the
// Builder ended, and the panel shows the tab of the subagent. A narrow stage shows one column at a
// time: the chat, the tab of the subagent, then the chat again.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import type { KeyLabels } from "../../replicas/keys";
import { ChildSession } from "../../replicas/studio/ChildSession";
import { ChildTab } from "../../replicas/studio/ChildTab";
import { ComposerDraft } from "../../replicas/studio/Composer";
import { ComposerMenu } from "../../replicas/studio/ComposerMenu";
import { GitPanel } from "../../replicas/studio/GitPanel";
import {
  FileMenuRow,
  MenuSection,
  ModelMenuRow,
  SessionMenuRow,
} from "../../replicas/studio/ReferenceMenuRow";
import { StudioWindow } from "../../replicas/studio/StudioWindow";
import { AgentText } from "../../replicas/transcript/AgentText";
import { ModelMention } from "../../replicas/transcript/ModelMention";
import { SubagentCard } from "../../replicas/transcript/SubagentCard";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { signature } from "../../sample/sessions";
import {
  ALT,
  COVER,
  EARLIER,
  FILE_ROWS,
  FILES,
  FIX,
  FRAME,
  MENU_SECTIONS,
  MESSAGE,
  MODELS,
  PARENT,
  PREVIEW,
  PROMPT,
  REFERENCE_COUNT,
  REPLY,
  RESULT,
  REVIEW_CALLS,
  REVIEWER,
  RUN,
  RUN_AGAIN,
  RUN_TESTS,
  SENT_TIME,
  TASK_SESSIONS,
  TITLE,
  WRITE_TESTS,
} from "./sample";

/** A bare `@` lists the sessions of the task, then files. A query lists the models that it matches. */
function Menus(): ReactElement {
  return (
    <>
      <ComposerMenu label="References" name="all" count={REFERENCE_COUNT}>
        <MenuSection first>{MENU_SECTIONS.task}</MenuSection>
        {TASK_SESSIONS.map((session, index) => (
          <SessionMenuRow key={session.role} {...session} active={index === 0} />
        ))}
        <MenuSection>{MENU_SECTIONS.files}</MenuSection>
        {FILE_ROWS.map((path) => (
          <FileMenuRow key={path} path={path} />
        ))}
      </ComposerMenu>
      <ComposerMenu label="References" name="models" count={MODELS.length}>
        {MODELS.map((target, index) => (
          <ModelMenuRow key={target.model} target={target} active={index === 0} />
        ))}
      </ComposerMenu>
    </>
  );
}

/** The session of the subagent: the prompt of the Builder, two calls, and the reply. */
function Review({ keys }: { keys: KeyLabels }): ReactElement {
  return (
    <ChildSession kind="subagent" session={REVIEWER} keys={keys}>
      <UserMessage time={RUN.prompt} row="prompt">
        {PROMPT}
      </UserMessage>
      <ToolRun calls={REVIEW_CALLS} folded />
      <AgentText signature={signature(REVIEWER)} worked={`${RUN.seconds}s`} row="reply">
        {REPLY.map((text) => (
          <Paragraph text={text} key={text} />
        ))}
      </AgentText>
    </ChildSession>
  );
}

export function DelegateView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame {...props} name="delegate" alt={ALT}>
      <StudioWindow
        frame={FRAME}
        keys={props.keys}
        className="child-studio"
        tabs={<ChildTab runtime={REVIEWER.runtime} title={TITLE} state="done" />}
        panels={{
          diffs: <GitPanel files={FILES} ahead={0} uncommitted={FILES.length} />,
          child: <Review keys={props.keys} />,
        }}
        composer={{
          menu: <Menus />,
          children: (
            <ComposerDraft>
              <span className="typed" data-piece="before" />
              <ModelMention target={REVIEWER} hidden data-piece="model" />
            </ComposerDraft>
          ),
        }}
      >
        <AgentText signature={signature(PARENT)} worked={EARLIER.worked} row="earlier">
          <Paragraph text={EARLIER.text} />
        </AgentText>
        <UserMessage time={SENT_TIME} row="message">
          {MESSAGE.before}
          <ModelMention target={REVIEWER} />
          {MESSAGE.after}
        </UserMessage>
        <SubagentCard
          runtime={REVIEWER.runtime}
          title={TITLE}
          state="done"
          detail={PREVIEW}
          duration={`${RUN.seconds}s`}
          time={RUN.start}
          row="card"
        />
        <ToolRun calls={[WRITE_TESTS, RUN_TESTS, FIX, COVER, RUN_AGAIN]} folded />
        <AgentText signature={signature(PARENT)} worked={RESULT.worked} row="result">
          <Paragraph text={RESULT.text} />
        </AgentText>
      </StudioWindow>
    </SceneFrame>
  );
}
