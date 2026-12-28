// The notification of an operation that runs in the background, such as the close of a task:
// BackgroundToast of background-operation-notifications.tsx in
// packages/frontend/src/features/session-startup. The title row is that of the startup notification, as the
// product shares its parts. The description has the workspace and the task, and one
// row for each step with its state. A scene moves `data-phase` and the state of each step.
import { Check, Circle, LoaderCircle, X } from "lucide-react";
import type { ReactElement } from "react";
import { ToastTitle, type ToastTitles } from "../shell/StartupToast";
import "../shell/Toast.css";
import "./OperationToast.css";

/** The titles of the close of a task, from background-operation-presentation.ts. */
export const CLOSE_TASK_TITLES = { running: "Closing task", ready: "Task closed" } as const;

/** The states of a step that the scenes show, from backgroundStepStatus. */
export const OPERATION_STEP_STATUS = {
  pending: "Pending",
  running: "In progress",
  completed: "Complete",
} as const;

/** A step of the operation, with the ID and the label that the host gives it. */
export type OperationStep = { id: string; label: string };

type OperationToastProps = {
  titles: ToastTitles;
  /** The workspace and the target, such as `fieldnotes · fieldnotes-c7v2`. */
  origin: string;
  steps: readonly OperationStep[];
};

export function OperationToast({ titles, origin, steps }: OperationToastProps): ReactElement {
  return (
    <div className="toast sut" data-operation-toast="" data-phase="running">
      <span className="toast-close">
        <X />
      </span>
      <div className="toast-content">
        <ToastTitle titles={titles} steps={steps.length} />
        <div className="sut-body">
          <div className="sut-text">
            <p>{origin}</p>
          </div>
          <ol className="opt-steps">
            {steps.map((step) => (
              <li data-step={step.id} data-state="pending" key={step.id}>
                <span className="opt-mark">
                  <Circle className="opt-pending" />
                  <LoaderCircle className="opt-working spin" />
                  <Check className="opt-completed" />
                </span>
                <span className="opt-label">{step.label}</span>
                <span className="opt-pending">{OPERATION_STEP_STATUS.pending}</span>
                <span className="opt-working">{OPERATION_STEP_STATUS.running}</span>
                <span className="opt-completed">{OPERATION_STEP_STATUS.completed}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
