import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { ArrowRight } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Kbd } from "@/components/ui/kbd";
import { prefersReducedMotion } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import { ENTRY_TIMING } from "../agent-chat-transcript-slide-controller";

/**
 * Grows and shrinks the cell smoothly when a prediction comes or goes in a draft that shows. The
 * animation starts at the height on screen and ends at the height of the content, which the editor
 * can still change in the next frame. So an accepted prediction, which keeps its height, does not
 * move. The transcript above is pinned to its end, so it follows each frame.
 */
const usePredictionHeightMotion = (draftKey: string, predictionText: string | null) => {
  const cellRef = useRef<HTMLDivElement | null>(null);
  const shownHeightRef = useRef<number | null>(null);
  const shownDraftRef = useRef(draftKey);
  const animationRef = useRef<Animation | null>(null);
  useEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    const observer = new ResizeObserver(([entry]) => {
      shownHeightRef.current = entry?.borderBoxSize[0]?.blockSize ?? null;
    });
    observer.observe(cell);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const isSameDraft = shownDraftRef.current === draftKey;
    shownDraftRef.current = draftKey;
    animationRef.current?.cancel();
    const cell = cellRef.current;
    const shownHeight = shownHeightRef.current;
    if (!cell || shownHeight === null || !isSameDraft || prefersReducedMotion()) return;
    // The transcript takes the room that the composer leaves, so the height itself has to move. It
    // moves once for a prediction, after the turn, and no text of the transcript lays out again.
    animationRef.current = cell.animate(
      [
        // react-doctor-disable-next-line react-doctor/no-layout-property-animation
        { height: `${shownHeight}px`, overflow: "clip" },
        // react-doctor-disable-next-line react-doctor/no-layout-property-animation
        { height: "auto", overflow: "clip" },
      ],
      ENTRY_TIMING,
    );
  }, [predictionText, draftKey]);
  return cellRef;
};

/**
 * The grid cell of the placeholder and the editor, so a wrapped prediction sets its height. The
 * editor aligns to the start, so its auto-resize measures only its own content. Under a wrapped
 * prediction the cell is taller than the editor, and a press there focuses the editor.
 */
export function ComposerEditorCell({
  draftKey,
  prediction,
  disabled,
  onPressBelowEditor,
  children,
}: {
  draftKey: string;
  prediction: ComposerPredictionModel | null;
  disabled: boolean;
  onPressBelowEditor: () => void;
  children: ReactNode;
}): ReactElement {
  const cellRef = usePredictionHeightMotion(draftKey, prediction?.text ?? null);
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
 * The text of the editor aligns to the middle of the line, which sets it a little lower than
 * baseline text. The placeholder text does the same, so an accepted prediction or a first typed
 * letter stays in place.
 */
export const EDITOR_TEXT_ALIGNMENT = "align-middle";

/** The offered prediction, or the placeholder of an empty draft. */
export function ComposerPlaceholder({
  prediction,
  predictionTextId,
  placeholder,
  textClassName,
  onAcceptPrediction,
}: {
  prediction: ComposerPredictionModel | null;
  predictionTextId: string;
  placeholder: string | null;
  textClassName: string | undefined;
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
    <div
      className={cn(
        "pointer-events-none col-start-1 row-start-1 min-w-0 truncate px-3 py-2.5 text-[15px] text-muted-foreground",
        textClassName,
        "leading-6",
      )}
    >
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
