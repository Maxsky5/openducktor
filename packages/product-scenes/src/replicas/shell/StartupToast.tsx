// The startup notification of session-startup-stack.tsx: a session that runs in the background
// shows its startup in a toast. The title row has the status icon, the title, the step count, and
// the chevron of the progress. The description has the origin and the steps. A start without a
// new worktree has no steps, so its description shows the activity, and its chevron shows only
// when the session is ready. The ready session has the close button and Open. A scene moves
// `data-phase` and the state of each step. A view that ends on the ready session renders it with
// `ready`.
import { ArrowUpRight, Check, ChevronDown, ChevronUp, LoaderCircle, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { flag } from "../flag";
import { type StartupStep, StartupSteps } from "../studio/StartupProgress";
import "../studio/StartupProgress.css";
import "./Toast.css";
import "./StartupToast.css";

type StartupToastProps = {
  /** The role of the task session, such as `Builder`. */
  role: string;
  /** The repository and the scope, such as `fieldnotes · fieldnotes-w5j3`. */
  origin: string;
  /** The steps of a new worktree. A start without a new worktree has none. */
  steps?: readonly StartupStep[];
  /** The markup shows the ready session with each step completed. */
  ready?: boolean;
};

/** The titles of a notification while its work runs and when it is ready. */
export type ToastTitles = { running: string; ready: string };

/** The titles of the notification of a task session of `role`, as startup-summary.ts words them. */
export function startupToastTitles(role: string): ToastTitles {
  return { running: `Starting ${role} session`, ready: `${role} session ready` };
}

/** The activity of a pending start without steps. */
export const STARTING_ACTIVITY = "Starting session";

type ToastTitleProps = {
  titles: ToastTitles;
  /** The number of steps. A notification without steps shows no count. */
  steps: number;
  /** The steps that are complete in the markup. */
  done?: number;
  children?: ReactNode;
};

/**
 * The title row of a notification with steps: the status icon, the title, and the step count, which
 * leaves when the work is ready.
 */
export function ToastTitle({ titles, steps, done = 0, children }: ToastTitleProps): ReactElement {
  return (
    <div className="toast-title sut-title">
      <span className="sut-icon">
        <LoaderCircle className="sut-running spin" />
        <Check className="sut-ready" />
      </span>
      <span className="sut-name">
        <span className="sut-running">{titles.running}</span>
        <span className="sut-ready">{titles.ready}</span>
      </span>
      <span className="sut-meta">
        {steps > 0 && (
          <span className="sut-count sut-running">
            <span data-step-count="">{done}</span>
            {`/${steps}`}
          </span>
        )}
        {children}
      </span>
    </div>
  );
}

export function StartupToast({
  role,
  origin,
  steps = [],
  ready = false,
}: StartupToastProps): ReactElement {
  const trace = steps.length > 0;
  const titles = startupToastTitles(role);
  return (
    <div className="toast sut" data-startup-toast="" data-phase={ready ? "ready" : "running"}>
      <span className="toast-close sut-ready">
        <X />
      </span>
      <div className="toast-content">
        <ToastTitle titles={titles} steps={steps.length} done={ready ? steps.length : 0}>
          <span className="sut-toggle" data-trace={flag(trace)}>
            {trace ? <ChevronUp className="i14" /> : <ChevronDown className="i14" />}
          </span>
        </ToastTitle>
        <div className="sut-body">
          <div className="sut-text">
            <p>{origin}</p>
            {!trace && <p className="sut-running">{STARTING_ACTIVITY}</p>}
          </div>
          {trace && <StartupSteps steps={steps} state={ready ? "completed" : "pending"} />}
        </div>
      </div>
      <span className="toast-open sut-ready">
        Open
        <ArrowUpRight className="i14" />
      </span>
    </div>
  );
}
