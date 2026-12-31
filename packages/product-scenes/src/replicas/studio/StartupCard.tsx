// The startup card of inline-session-startup.tsx at the top of a transcript, while a new
// workspace session starts: the status icon, the title, the step count, and the chevron in the
// toggle, then the startup steps of session-startup-trace.tsx under a border. A ready session shows
// the close button. The card stays folded to its title row, which names the running step, until the
// visitor opens it. A clean start folds it again when the session is ready. A scene moves
// `data-phase`, `data-open`, the running step, and the state of each step with startup-card.ts. The
// markup shows the first step of the start: each step is pending. With `ready`, it shows the end of
// a clean start: each step is completed.
import { Check, ChevronDown, LoaderCircle, X } from "lucide-react";
import type { ReactElement } from "react";
import { type StartupStep, StartupSteps } from "./StartupProgress";
import "./StartupCard.css";

/** The titles of the card of a workspace session, as startupTitle of startup-summary.ts words them. */
export const STARTUP_CARD_TITLES = {
  running: "Starting session",
  ready: "Session ready",
} as const;

type StartupCardProps = {
  steps: readonly StartupStep[];
  /** The card is in the markup but shows only later. */
  hidden?: boolean;
  /** The session is ready in the static frame. */
  ready?: boolean;
};

export function StartupCard({ steps, hidden, ready = false }: StartupCardProps): ReactElement {
  return (
    <div className="isu-owner" hidden={hidden} data-startup-card="">
      <div className="isu" data-phase={ready ? "ready" : "running"} data-startup-box="">
        <div className="isu-head">
          <span className="isu-toggle" data-startup-toggle="">
            <span className="isu-icon">
              <LoaderCircle className="isu-running spin" />
              <Check className="isu-ready" />
            </span>
            <span className="isu-title">
              <span className="isu-running">{STARTUP_CARD_TITLES.running}</span>
              <span className="isu-ready">{STARTUP_CARD_TITLES.ready}</span>
              <span className="isu-activity isu-running" data-startup-activity="">
                {steps[0]?.label}
              </span>
            </span>
            <span className="isu-count">
              <span data-step-count="">{ready ? steps.length : 0}</span>
              {`/${steps.length}`}
            </span>
            <span className="isu-chevron">
              <ChevronDown />
            </span>
          </span>
          <span className="isu-dismiss isu-ready">
            <X />
          </span>
        </div>
        <div className="isu-body">
          <StartupSteps steps={steps} state={ready ? "completed" : "pending"} />
        </div>
      </div>
    </div>
  );
}
