import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { ArrowRight } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef } from "react";
import { Kbd } from "@/components/ui/kbd";
import { prefersReducedMotion } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import { ENTRY_TIMING } from "./agent-chat-transcript-slide-controller";
import { COMPOSER_EDITOR_MIN_HEIGHT_PX } from "./use-agent-chat-layout";

/** A smaller change is a rounding of the line height, as for a prediction of one line. */
const MIN_HEIGHT_CHANGE_PX = 2;

/**
 * Grows and shrinks the cell smoothly when a prediction comes or goes in a session that shows. The
 * animation ends at the height of the content, so an accepted prediction, which keeps its height,
 * does not move. The transcript above is pinned to its end, so it follows each frame.
 */
const usePredictionHeightMotion = (sessionKey: string | null, predictionText: string | null) => {
  const cellRef = useRef<HTMLDivElement | null>(null);
  const shownRef = useRef<{ sessionKey: string | null; height: number } | null>(null);
  useLayoutEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    const previous = shownRef.current;
    const isSameSession = previous?.sessionKey === sessionKey;
    // Most sessions show without a prediction, so their first render reads no layout.
    const height =
      isSameSession || predictionText !== null
        ? cell.getBoundingClientRect().height
        : COMPOSER_EDITOR_MIN_HEIGHT_PX;
    // A prediction comes only to an empty draft. The draft before it can have had more lines.
    shownRef.current = {
      sessionKey,
      height: predictionText === null ? COMPOSER_EDITOR_MIN_HEIGHT_PX : height,
    };
    if (!isSameSession || prefersReducedMotion()) return;
    if (Math.abs(height - previous.height) < MIN_HEIGHT_CHANGE_PX) return;
    // The transcript takes the room that the composer leaves, so the height itself has to move. It
    // moves once for a prediction, after the turn, and no text of the transcript lays out again.
    cell.animate(
      [
        // react-doctor-disable-next-line react-doctor/no-layout-property-animation
        { height: `${previous.height}px`, overflow: "clip" },
        // react-doctor-disable-next-line react-doctor/no-layout-property-animation
        { height: "auto", overflow: "clip" },
      ],
      ENTRY_TIMING,
    );
  }, [predictionText, sessionKey]);
  return cellRef;
};

/**
 * The grid cell of the placeholder and the editor, so a wrapped prediction sets its height. The
 * editor aligns to the start, so its auto-resize measures only its own content. Under a wrapped
 * prediction the cell is taller than the editor, and a press there focuses the editor.
 */
export function ComposerEditorCell({
  sessionKey = null,
  prediction,
  disabled,
  onPressBelowEditor,
  children,
}: {
  sessionKey: string | null | undefined;
  prediction: ComposerPredictionModel | null;
  disabled: boolean;
  onPressBelowEditor: () => void;
  children: ReactNode;
}): ReactElement {
  const cellRef = usePredictionHeightMotion(sessionKey, prediction?.text ?? null);
  return (
    <div
      ref={cellRef}
      role="presentation"
      className={cn(
        "grid grid-cols-1 [interpolate-size:allow-keywords]",
        !disabled && "cursor-text",
      )}
      onMouseDown={(event) => {
        if (disabled || event.target !== event.currentTarget) return;
        event.preventDefault();
        onPressBelowEditor();
      }}
    >
      {children}
    </div>
  );
}

/**
 * The text spans of the editor align to the middle of the line, which sets them 1.5 pixels lower
 * than baseline text. The placeholder text does the same, so an accepted prediction or a first
 * typed letter stays in place.
 */
const EDITOR_TEXT_ALIGNMENT = "align-middle";

/** The offered prediction, or the placeholder of an empty draft. */
export function ComposerPlaceholder({
  prediction,
  predictionTextId,
  placeholder,
  onAcceptPrediction,
}: {
  prediction: ComposerPredictionModel | null;
  predictionTextId: string;
  placeholder: string | null;
  onAcceptPrediction: () => void;
}): ReactElement | null {
  if (prediction)
    return (
      <ComposerPrediction
        textId={predictionTextId}
        text={prediction.text}
        onAccept={onAcceptPrediction}
      />
    );
  if (placeholder === null) return null;
  // An empty draft keeps a one-line editor, so the placeholder stays on one line.
  return (
    <div className="pointer-events-none col-start-1 row-start-1 min-w-0 truncate px-3 py-2.5 text-[15px] leading-6 text-muted-foreground">
      <span className={EDITOR_TEXT_ALIGNMENT}>{placeholder}</span>
    </div>
  );
}

/**
 * The predicted next prompt in place of the placeholder, with the control that uses it. The text
 * wraps and grows the composer up to the editor height limit. Only the control takes the pointer,
 * so a click on the text still places the caret in the editor.
 */
function ComposerPrediction({
  textId,
  text,
  onAccept,
}: {
  textId: string;
  text: string;
  onAccept: () => void;
}): ReactElement {
  return (
    <div className="pointer-events-none relative z-20 col-start-1 row-start-1 max-h-[220px] overflow-hidden whitespace-pre-wrap break-words px-3 py-2.5 text-[15px] leading-6 text-muted-foreground">
      <span id={textId} className={EDITOR_TEXT_ALIGNMENT}>
        {text}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Use suggested prompt"
        title="Use suggested prompt"
        className="pointer-events-auto ml-1.5 inline-flex cursor-pointer items-center rounded-sm align-middle text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAccept}
      >
        <Kbd className="pointer-coarse:hidden">⇥ Tab</Kbd>
        <ArrowRight aria-hidden="true" className="hidden size-4 pointer-coarse:inline" />
      </button>
    </div>
  );
}
