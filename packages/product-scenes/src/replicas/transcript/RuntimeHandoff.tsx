// The handoff of a session to another runtime, from agent-chat-runtime-handoff.tsx.
// `HandoffNotice` shows above the composer box while the visitor has another harness selected: the
// two models, what the send shares, and Cancel. `HandoffMarker` is the transcript row where the new
// harness takes over, with the names of the two harnesses. handoff.ts moves them.
import { ArrowRight, ArrowRightLeft, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { modelName, type ModelRef, RUNTIME_LABELS, type RuntimeKind } from "../../sample/models";
import { Button } from "../ui/Button";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import "./RuntimeHandoff.css";

/**
 * The words of the notice and of the marker: the titles and the details of projectHandoffNotice in
 * runtime-handoff.ts, the title of the marker in use-runtime-handoff-transcript.ts, and the button
 * of RuntimeHandoffCue.
 */
export const HANDOFF_TEXT = {
  pending: "Handoff pending",
  sending: "Sending handoff…",
  details: "Sending can share earlier messages and some chat activity.",
  cancel: "Cancel",
  marker: "Handoff",
} as const;

function Side({ runtime, label }: { runtime: RuntimeKind; label: string }): ReactElement {
  return (
    <span className="ho-side">
      <RuntimeIcon kind={runtime} />
      <span>{label}</span>
    </span>
  );
}

/** The line with the title and the two sides, between two rules: RuntimeHandoffDivider. */
function HandoffDivider({
  title,
  from,
  to,
}: {
  title: string;
  from: ReactNode;
  to: ReactNode;
}): ReactElement {
  return (
    <div className="ho-divider">
      <i />
      <span className="ho-label">
        <span className="ho-title">
          <span className="ho-badge">
            <ArrowRightLeft className="i14" />
          </span>
          <span data-handoff-title="">{title}</span>
        </span>
        <span className="ho-sides">
          {from}
          <ArrowRight className="i14 ho-arrow" />
          <span className="ho-to">{to}</span>
        </span>
      </span>
      <i />
    </div>
  );
}

type HandoffNoticeProps = {
  from: ModelRef;
  to: ModelRef;
  /** The static frame is before the selection or after the send, so the notice is hidden. */
  hidden?: boolean;
};

export function HandoffNotice({ from, to, hidden = false }: HandoffNoticeProps): ReactElement {
  return (
    <div className="ho-notice" hidden={hidden} data-handoff-notice="">
      <HandoffDivider
        title={HANDOFF_TEXT.pending}
        from={<Side runtime={from.runtime} label={modelName(from)} />}
        to={<Side runtime={to.runtime} label={modelName(to)} />}
      />
      <div className="ho-details">
        <p>{HANDOFF_TEXT.details}</p>
        <Button variant="outline" size="xs" className="ho-cancel" data-handoff-cancel="">
          <X className="i12" />
          {HANDOFF_TEXT.cancel}
        </Button>
      </div>
    </div>
  );
}

type HandoffMarkerProps = { from: RuntimeKind; to: RuntimeKind; row?: string };

export function HandoffMarker({ from, to, row }: HandoffMarkerProps): ReactElement {
  return (
    <div className="ho-marker" data-row={row}>
      <HandoffDivider
        title={HANDOFF_TEXT.marker}
        from={<Side runtime={from} label={RUNTIME_LABELS[from]} />}
        to={<Side runtime={to} label={RUNTIME_LABELS[to]} />}
      />
    </div>
  );
}
