// The composer of a mobile session, as session-composer.tsx and composer-controls.tsx in
// apps/mobile/src/features/composer: the message field with the placeholder of the composer
// policy, and the bar with attach and the model and effort at the start, and the context ring,
// Stop, and Send at the end. While the agent works, the runtime ray circles the card. While a
// request waits, the card has the warning outline and the placeholder says Waiting. Stop shows in
// both states. A scene changes `data-activity` with composerActivity of
// replicas/shell/composer.ts. A scene types a draft into `data-typed` and sets `data-draft` on the
// card: the draft and its caret replace the placeholder and Send opens. The diff comments that go
// with the next message show as chips at the top of the card, and they open Send too.
import { ChevronsUpDown, Paperclip, SendHorizontal } from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { effortLabel, modelName } from "../../sample/models";
import type { Session } from "../../sample/sessions";
import { Ray } from "../ui/Ray";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import type { Activity } from "../vocabulary";
import { type FeedbackComment, FeedbackChips } from "./FeedbackChip";
import "./MobileComposer.css";

/**
 * The placeholders of the field: the compact trigger labels of composer-presentation.ts, and the
 * word of session-composer.tsx while a request waits. Every runtime searches files and offers
 * commands and skills. The host offers the models of the other runtimes, and `#` finds pull
 * requests.
 */
export const COMPOSER_PLACEHOLDERS = {
  ready: "@ files, models · / commands · $ skills · # PRs",
  waiting: "Waiting",
} as const;

type MobileComposerProps = {
  session: Session;
  activity: Activity;
  /** The Message Queue on the top edge of the card, as `QueuePanel` of MessageQueue.tsx. */
  queue?: ReactNode;
  /**
   * The diff comments that go with the next message. The card has `data-comments` while it holds
   * them, and a scene removes it when the message goes.
   */
  comments?: readonly FeedbackComment[];
};

export function MobileComposer({
  session,
  activity,
  queue,
  comments = [],
}: MobileComposerProps): ReactElement {
  const meter: CSSProperties & { "--used": number } = { "--used": session.used };
  return (
    <div className="mob-composer" data-runtime={session.runtime}>
      {queue}
      <div
        className="mob-composer-card"
        data-activity={activity}
        data-composer=""
        data-feedback="none"
        data-comments={comments.length > 0 ? "" : undefined}
      >
        <Ray className="mob-composer-ray" />
        {comments.length > 0 && <FeedbackChips comments={comments} pending />}
        <p className="mob-composer-field">
          <span className="mob-composer-typed" data-typed="" />
          <span className="mob-caret" />
          <span className="mob-composer-hint" data-for="ready">
            {COMPOSER_PLACEHOLDERS.ready}
          </span>
          <span className="mob-composer-hint" data-for="waiting">
            {COMPOSER_PLACEHOLDERS.waiting}
          </span>
        </p>
        <div className="mob-composer-bar">
          <span className="mob-composer-start">
            <span className="mob-composer-quiet">
              <Paperclip />
            </span>
            <span className="mob-composer-model">
              <RuntimeIcon kind={session.runtime} />
              <span className="mob-composer-model-name">{modelName(session)}</span>
              <span className="mob-composer-effort">· {effortLabel(session.effort)}</span>
              <ChevronsUpDown />
            </span>
          </span>
          <span className="mob-composer-end">
            <span className="mob-composer-usage">
              <svg
                className="mob-composer-ring"
                style={meter}
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="6" />
                <circle cx="8" cy="8" r="6" pathLength={100} />
              </svg>
            </span>
            <span className="mob-composer-stop" data-stop="" data-feedback="scale">
              <i />
            </span>
            <span className="mob-composer-send" data-send="" data-feedback="scale">
              <SendHorizontal />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
