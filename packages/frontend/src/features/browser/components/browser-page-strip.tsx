import { type KeyboardEvent, type PointerEvent, type ReactElement, useRef } from "react";
import { cn } from "@/lib/utils";
import { BROWSER_PAGE_STRIP_SIZE } from "../browser-page-geometry";

/** The shortest thumb, so a long page keeps a thumb that the pointer can take. */
const MIN_THUMB = 24;
/** The pan of one arrow key, in CSS px. */
const KEY_STEP = 40;

/** The pan after a key on a focused strip, or null for a key that does not pan. */
const keyPan = (
  key: string,
  horizontal: boolean,
  pan: number,
  pageStep: number,
  maxPan: number,
): number | null => {
  switch (key) {
    case horizontal ? "ArrowLeft" : "ArrowUp":
      return pan - KEY_STEP;
    case horizontal ? "ArrowRight" : "ArrowDown":
      return pan + KEY_STEP;
    case "PageUp":
      return pan - pageStep;
    case "PageDown":
      return pan + pageStep;
    case "Home":
      return 0;
    case "End":
      return maxPan;
    default:
      return null;
  }
};

export type BrowserPageStripProps = {
  orientation: "horizontal" | "vertical";
  /** The ID of the page area that the strip pans. */
  controls: string;
  /** The page length on this axis, in CSS px of the window. */
  pageLength: number;
  /**
   * The length of the strip, which is the length of the page area on this axis. A strip shows only
   * while the page is longer, so this is also the length of the visible part of the page.
   */
  trackLength: number;
  /** The page point at the start of the visible part. */
  pan: number;
  /** Asks the host to pan to this point. The host keeps it inside the page. */
  onPan: (pan: number) => void;
};

/**
 * A scroll strip of a page that is larger than its page area. It sits outside the native page, so
 * the window gets its input. Dragging the thumb pans the page, and a click on the track pans one
 * visible length toward the click.
 */
export function BrowserPageStrip({
  orientation,
  controls,
  pageLength,
  trackLength,
  pan,
  onPan,
}: BrowserPageStripProps): ReactElement {
  const horizontal = orientation === "horizontal";
  const drag = useRef<{ start: number; pan: number; perPixel: number } | null>(null);
  const maxPan = Math.max(0, pageLength - trackLength);
  const thumb = Math.min(
    trackLength,
    Math.max(MIN_THUMB, (trackLength * trackLength) / pageLength),
  );
  const room = trackLength - thumb;
  // The host pan can briefly pass the edge after the page shrinks, so the thumb stays in the track.
  const thumbStart = maxPan === 0 ? 0 : (Math.min(pan, maxPan) / maxPan) * room;
  const along = (event: PointerEvent): number => (horizontal ? event.clientX : event.clientY);

  const startDrag = (event: PointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: along(event), pan, perPixel: room > 0 ? maxPan / room : 0 };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (current === null) return;
    onPan(current.pan + (along(event) - current.start) * current.perPixel);
  };
  const endDrag = (): void => {
    drag.current = null;
  };

  const pageTowardClick = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    const point = along(event) - (horizontal ? box.left : box.top);
    onPan(point < thumbStart ? pan - trackLength : pan + trackLength);
  };

  const handleKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = keyPan(event.key, horizontal, pan, trackLength, maxPan);
    if (next === null) return;
    event.preventDefault();
    onPan(next);
  };

  return (
    <div
      role="scrollbar"
      tabIndex={0}
      aria-label={horizontal ? "Pan the page horizontally" : "Pan the page vertically"}
      aria-orientation={orientation}
      aria-controls={controls}
      aria-valuemin={0}
      aria-valuemax={Math.round(maxPan)}
      aria-valuenow={Math.round(Math.min(pan, maxPan))}
      data-testid={`browser-page-strip-${orientation}`}
      className="relative shrink-0 touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      style={
        horizontal
          ? { width: trackLength, height: BROWSER_PAGE_STRIP_SIZE }
          : { width: BROWSER_PAGE_STRIP_SIZE, height: trackLength }
      }
      onPointerDown={pageTowardClick}
      onKeyDown={handleKey}
    >
      <div
        data-testid={`browser-page-strip-${orientation}-thumb`}
        className={cn(
          "absolute rounded-full bg-border",
          horizontal ? "inset-y-0.5" : "inset-x-0.5",
        )}
        style={horizontal ? { left: thumbStart, width: thumb } : { top: thumbStart, height: thumb }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  );
}
