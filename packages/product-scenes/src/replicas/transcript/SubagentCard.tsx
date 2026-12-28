// The card of an OpenDucktor subagent in the transcript of its parent, from subagent-message.tsx
// and subagent-preview.tsx: the runtime icon with the status dot on its corner, the title of the
// run, the state or the start of the reply, the run time, and the time of the start. A run with a
// session shows a chevron and opens on a click. A run that still works has the Stop subagent
// button. subagent-card.ts moves the card through its states.
import { ChevronRight, Square } from "lucide-react";
import type { ReactElement } from "react";
import type { RuntimeKind } from "../../sample/models";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import { StatusDot } from "../ui/StatusDot";
import "./SubagentCard.css";

/**
 * The states of a run that the scenes show. A run that starts has a gray dot and no session yet, a
 * run that works has the glowing blue dot, and a run that ended has a green dot.
 */
export type SubagentState = "starting" | "running" | "done";

/** The words of the states: runStatus and runDelivery of subagent-run-details.ts. */
export const SUBAGENT_DETAILS = {
  starting: "Starting",
  running: "Running",
  sending: "Sending result",
} as const;

type SubagentCardProps = {
  /** The runtime of the subagent, which can differ from the runtime of the parent. */
  runtime: RuntimeKind;
  title: string;
  state: SubagentState;
  /** The state, or the start of the reply of a run that ended. */
  detail: string;
  duration: string;
  time: string;
  row?: string | undefined;
};

export function SubagentCard({
  runtime,
  title,
  state,
  detail,
  duration,
  time,
  row,
}: SubagentCardProps): ReactElement {
  return (
    <div className="sa-row" data-row={row}>
      <div className="sa" data-subagent={state}>
        <span className="sa-main" data-subagent-open="">
          <span className="sa-icon">
            <RuntimeIcon kind={runtime} />
            <span className="sa-mark" data-subagent-dot="">
              <i className="sa-dot" />
              <StatusDot state="running" className="sa-live" />
            </span>
          </span>
          <span className="sa-text">
            <span className="sa-title">{title}</span>
            <span className="sa-detail" data-subagent-detail="">
              {detail}
            </span>
          </span>
          <span className="sa-timing">
            <span className="sa-duration" data-subagent-duration="">
              {duration}
            </span>
            <span className="sa-time">{time}</span>
          </span>
          <ChevronRight className="i14 sa-chevron" />
        </span>
        <span className="sa-stop">
          <Square className="i12" />
        </span>
      </div>
    </div>
  );
}
