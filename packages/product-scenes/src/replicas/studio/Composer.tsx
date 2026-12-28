// The composer of agent-chat-composer.tsx: the draft, the attach button, the model picker trigger,
// the context meter, and the send and stop buttons. While a new session starts, the box has
// `data-starting`: Send shows its spinner, and the placeholder that a scene gives in a
// `when-starting` child takes the place of the hints. The trigger sums up the runtime, the agent
// profile of OpenCode, the model, the effort, and a speed above Standard. The running ray circles
// the box while an agent works. The children hold more draft content, the menu opens above the
// draft, the queue holds the queued messages above the box, the goal row sits on the top edge of the
// box, and the feedback of the next message sits as chips at the top of the box.
import { LoaderCircle, Paperclip, SendHorizontal, Square } from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { contextUse, type Session } from "../../sample/sessions";
import { flag } from "../flag";
import { compactTokens } from "../format";
import { type KeyLabels, steerKey } from "../keys";
import type { Activity } from "../vocabulary";
import { ModelTrigger } from "../models/ModelTrigger";
import { Ray } from "../ui/Ray";
import { composerHints } from "./composer-hints";
import "./Composer.css";

/** The keys that queue and steer, which the placeholder adds while the agent works. */
export function queueHints(keys: KeyLabels): string {
  return `Enter to queue; ${steerKey(keys)} to steer`;
}

type ComposerProps = {
  session: Session;
  /** The keys of the platform. The placeholder names the steer shortcut while the agent works. */
  keys: KeyLabels;
  /** The activity of the static frame. A scene changes `data-activity` of the box. */
  activity?: Activity;
  /** The trigger hints of the placeholder. The default is every hint of the runtime. */
  hints?: string | undefined;
  /** The chips of the feedback that the next message carries, in PendingFeedback. */
  feedback?: ReactNode;
  /** The menu above the draft, such as the slash commands. */
  menu?: ReactNode;
  /** The queued messages above the box. */
  queue?: ReactNode;
  /** The goal row on the top edge of the box, under the queue. */
  goal?: ReactNode;
  /** The agent profile of a runtime with agent profiles, such as build of OpenCode. */
  agent?: string;
  /**
   * The draft of the static frame has text to send: the placeholder hides, and Send is on. A
   * scene that types the draft clears both.
   */
  filled?: boolean;
  /**
   * The context meter shows in the static frame. The draft of a new session has no session, so a
   * scene shows its meter only when the session has used context.
   */
  meter?: boolean;
  /** More draft content after the placeholder. */
  children?: ReactNode;
};

function ModelControls({
  session,
  agent,
}: {
  session: Session;
  agent: string | undefined;
}): ReactElement {
  return (
    <span>
      <span className="st-attach">
        <Paperclip className="i14" />
      </span>
      <ModelTrigger variant="composer" value={{ ...session, profile: agent ?? session.profile }} />
    </span>
  );
}

export function Composer({
  session,
  keys,
  activity = "idle",
  hints = composerHints(session.runtime),
  feedback,
  menu,
  queue,
  goal,
  agent,
  filled = false,
  meter: showMeter = true,
  children,
}: ComposerProps): ReactElement {
  const context = contextUse(session);
  const meter: CSSProperties & { "--used": number } = { "--used": context.percent };
  return (
    <div className="st-composer">
      {queue}
      {goal}
      <div className="st-box" data-activity={activity} data-composer="">
        <Ray className="st-ray" />
        {feedback}
        <div className="st-draft">
          {menu}
          <div className="st-editor" data-editor="" data-draft={flag(filled)}>
            <span className="when-ready">
              <span data-hints="">{hints}</span>
              <span className="when-working">{`; ${queueHints(keys)}`}</span>
            </span>
            {children}
          </div>
        </div>
        <div className="st-controls">
          <ModelControls session={session} agent={agent} />
          <span>
            <span className="st-context" style={meter} hidden={!showMeter} data-meter="">
              <svg className="st-ring" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="6" />
                <circle cx="8" cy="8" r="6" pathLength={100} />
              </svg>
              <small data-tokens="">{compactTokens(context.tokens)}</small>
            </span>
            <span className="st-actions">
              <span className="st-stop">
                <Square className="i12" />
              </span>
              <span className="st-send" data-send="" data-ready={flag(filled)}>
                <SendHorizontal className="i14 st-send-icon" />
                <LoaderCircle className="i14 st-send-busy spin" />
              </span>
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

type ComposerDraftProps = {
  /** The typed text of the static frame, with `filled` on the composer. */
  text?: string;
  /** The parts before the typed text, such as a chip. */
  children?: ReactNode;
};

/**
 * The draft that a scene types over the placeholder, with composerDraft of shell/composer.ts. The
 * children come before the typed text, such as a chip.
 */
export function ComposerDraft({ text, children }: ComposerDraftProps): ReactElement {
  return (
    <span className="st-draft-text">
      {children}
      <span className="typed" data-typed="">
        {text}
      </span>
    </span>
  );
}
