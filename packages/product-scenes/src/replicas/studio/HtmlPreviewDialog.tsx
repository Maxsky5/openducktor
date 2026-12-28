// The full-screen view of a published page: HtmlPreviewDialog of agent-chat-html-preview.tsx. The
// header shows the title with Preview and Source, and the close button sits in its corner. The bar
// of HtmlPreviewViewport in html-preview-viewport.tsx holds the width of the page, its zoom, and
// Reload preview. The page fills the rest, and the children draw it. The page loads again in this
// view, so it starts in its first state.
import { ChevronDown, Minus, MoveHorizontal, Plus, RotateCw, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { HtmlPreview } from "./HtmlPreview";
import "./StartDialog.css";
import "./HtmlPreviewDialog.css";

/** The modes of the view, in the order of the buttons. */
export const PREVIEW_MODES = ["Preview", "Source"] as const;
/** The label of the page width that follows the dialog. */
export const RESPONSIVE_WIDTH = "Responsive";

type HtmlPreviewDialogProps = { title: string; children: ReactNode };

function ViewportBar(): ReactElement {
  return (
    <div className="hd-bar">
      <span className="hd-bar-width">
        <MoveHorizontal />
        <span>{RESPONSIVE_WIDTH}</span>
        <ChevronDown className="i12" />
      </span>
      <span className="hd-zoom">
        <span className="hd-bar-icon">
          <Minus />
        </span>
        <span className="hd-zoom-percent">100%</span>
        <span className="hd-bar-icon">
          <Plus />
        </span>
      </span>
      <span className="hd-bar-icon">
        <RotateCw />
      </span>
    </div>
  );
}

export function HtmlPreviewDialog({ title, children }: HtmlPreviewDialogProps): ReactElement {
  return (
    <div className="st-overlay">
      <div className="st-dialog hd" data-dialog-box="">
        <div className="hd-head">
          <b>{title}</b>
          <span className="hd-modes">
            {PREVIEW_MODES.map((mode, index) => (
              <span key={mode} data-pressed={index === 0 ? "" : undefined}>
                {mode}
              </span>
            ))}
          </span>
        </div>
        <ViewportBar />
        <HtmlPreview>{children}</HtmlPreview>
        <span className="st-dialog-close" data-dialog-close="">
          <X />
        </span>
      </div>
    </div>
  );
}
