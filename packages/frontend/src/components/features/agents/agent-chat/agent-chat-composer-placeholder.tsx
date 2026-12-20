import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { ArrowRight } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";

/**
 * The grid cell of the placeholder and the editor, so a wrapped prediction sets its height. The
 * editor aligns to the start, so its auto-resize measures only its own content. Under a wrapped
 * prediction the cell is taller than the editor, and a press there focuses the editor.
 */
export function ComposerEditorCell({
  disabled,
  onPressBelowEditor,
  children,
}: {
  disabled: boolean;
  onPressBelowEditor: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      role="presentation"
      className={cn("grid grid-cols-1", !disabled && "cursor-text")}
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
