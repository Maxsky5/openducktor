// A page that the agent publishes with odt_publish_html, in its place in the transcript. While the
// agent writes the page, the row is a tool line: a spinner while the call is prepared, and moving
// bars while it runs. A completed call shows the page itself, with no card, border, or title: first
// the loading text, then the page in its frame with the Open full screen button. A scene switches
// `data-state` of the row with html-preview.ts. The children draw the page. Sources:
// agent-chat-html-preview.tsx, html-preview-frame.tsx, and agent-chat-regular-tool-summary.tsx in
// packages/frontend/src/components/features/agents/agent-chat.
import { LoaderCircle, Maximize2 } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { RunningBars } from "./RunningBars";
import "./HtmlPreviewRow.css";

/** The display name of the odt_publish_html call: agent-chat-runtime-presentation.ts. */
export const HTML_PREVIEW_CALL = "HTML Preview";
/** The status text of a page that loads. */
export const LOADING_PREVIEW = "Loading preview…";

/**
 * The state of the row: the agent writes the call, the call runs, the page loads, or the page
 * shows.
 */
export type HtmlPreviewState = "preparing" | "running" | "loading" | "ready";

type HtmlPreviewRowProps = {
  time: string;
  row?: string;
  /** The published page. */
  children: ReactNode;
};

export function HtmlPreviewRow({ time, row, children }: HtmlPreviewRowProps): ReactElement {
  return (
    <div className="hp" data-row={row} data-state={"ready" satisfies HtmlPreviewState}>
      <div className="hp-call">
        <span className="hp-call-icon">
          <LoaderCircle className="i12 spin" />
          <RunningBars className="hp-call-bars" />
        </span>
        <span className="hp-call-name">{HTML_PREVIEW_CALL}</span>
        <span className="hp-call-time">{time}</span>
      </div>
      <div className="hp-page">
        <p className="hp-loading">{LOADING_PREVIEW}</p>
        <div className="hp-frame">{children}</div>
        <span className="hp-full" data-full-screen="">
          <Maximize2 className="i14" />
        </span>
      </div>
    </div>
  );
}
