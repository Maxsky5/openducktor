// A comment on the exact passage of a reply. The agent gave a fix in three steps. The visitor
// selects the third step, writes a comment on it, and sends it with the next message. The markup
// holds the last frame: the agent answered the point, and the chip of the sent message shows its
// quote and its comment. Sources: packages/frontend/src/features/chat-citations and
// packages/frontend/src/features/feedback.
import type { ReactElement, ReactNode } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { CitedPassage, CommentButton, PassagePin } from "../../replicas/feedback/CitedPassage";
import {
  FeedbackChip,
  FeedbackMessage,
  PendingFeedback,
} from "../../replicas/feedback/FeedbackChip";
import { NewComment, SentComment } from "../../replicas/feedback/PassageComment";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Pointer } from "../../replicas/shell/Pointer";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { RepoActions } from "../../replicas/studio/RepoActions";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { AgentText } from "../../replicas/transcript/AgentText";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { signature } from "../../sample/sessions";
import { COMMENT, ENTRY, FIRST, OTHERS, SECOND, SESSION, SOURCE, TITLE } from "./sample";
import "./view.css";

/** The numbered steps of a reply, from the number `start`. */
function Steps({ start = 1, children }: { start?: number; children: ReactNode }): ReactElement {
  return (
    <ol className="ct-steps" start={start}>
      {children}
    </ol>
  );
}

function CiteRows(): ReactElement {
  return (
    <>
      <UserMessage time={FIRST.time} row="question">
        {FIRST.message}
      </UserMessage>
      <AgentText signature={signature(SESSION)} worked={FIRST.worked} row="reply">
        <div data-passage-reply="">
          <Paragraph text={FIRST.cause} />
        </div>
        <Steps>
          {FIRST.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
          <li data-passage-line="">
            <PassagePin />
            <CitedPassage>{FIRST.passage}</CitedPassage>
          </li>
        </Steps>
        <Paragraph text={FIRST.scope} />
      </AgentText>
      <FeedbackMessage
        time={SECOND.time}
        row="message"
        feedback={<FeedbackChip target={SOURCE} text={COMMENT} open />}
        card={
          <SentComment
            target={SOURCE}
            quote={
              <ol start={3}>
                <li>{FIRST.passage}</li>
              </ol>
            }
            comment={COMMENT}
          />
        }
      >
        {SECOND.message}
      </FeedbackMessage>
      <AgentText signature={signature(SESSION)} worked={SECOND.worked} row="answer">
        <Paragraph text={SECOND.answer} />
        <Steps start={3}>
          <li>{SECOND.step}</li>
        </Steps>
      </AgentText>
    </>
  );
}

export function CiteView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="cite"
      alt="A workspace session, Why do tags drop on sync?, on Claude Code. The reply of the agent gives a fix in three steps. The visitor selects the text of step 3, Delete the change log after each sync. A Comment button shows above the selection. The visitor selects it, and a box opens at the passage: Comment on Agent message. The visitor writes: A phone that was offline for a week still needs it. The passage gets a mark and a pin, and the composer shows a chip with the comment. The visitor adds the text The rest is good, and sends the message. The sent message starts with the chip. The agent answers that point: step 3 now deletes a change only when every device has it. Then the visitor selects the chip, and a card shows the quote of step 3, the comment, and Show in source."
    >
      <AppWindow
        chrome={{
          sidebar: "collapsed",
          nav: { scope: "current", entries: [ENTRY, ...OTHERS] },
        }}
        keys={props.keys}
        className="ct-window"
        data-runtime={SESSION.runtime}
        overlay={
          <>
            <CommentButton />
            <NewComment target={SOURCE} />
            <Pointer />
          </>
        }
      >
        <SessionPane
          header={
            <WorkspaceSessionHeader title={TITLE}>
              <RepoActions />
            </WorkspaceSessionHeader>
          }
          chat={<CiteRows />}
          composer={
            <Composer
              session={SESSION}
              keys={props.keys}
              feedback={
                <PendingFeedback hidden>
                  <FeedbackChip target={SOURCE} text={COMMENT} removable />
                </PendingFeedback>
              }
            >
              <ComposerDraft />
            </Composer>
          }
        />
      </AppWindow>
    </SceneFrame>
  );
}
