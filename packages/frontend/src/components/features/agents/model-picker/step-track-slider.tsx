import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import {
  createStepTrackAnimator,
  DEFAULT_TRACK_WIDTH,
  fillStrengthFor,
  SPEED_STREAKS,
  type StepTrackAnimator,
  type StepTrackFillLike,
  type StepTrackStopLike,
} from "./step-track-animator";
import {
  centerFor,
  EDGE_PAD,
  findNextEnabled,
  layoutTrack,
  nearestEnabled,
  THUMB_HEIGHT,
  TRACK_HEIGHT,
  thumbBounds,
  valueAt,
} from "./step-track-geometry";
import "./step-track-slider.css";

export type StepTrackSliderStop = StepTrackStopLike;
export type StepTrackSliderFill = StepTrackFillLike;

const DRAG_THRESHOLD_PX = 4;

type PointerSession = {
  pointerId: number;
  startX: number;
  trackLeft: number;
  trackWidth: number;
  dragging: boolean;
  labelIndex: number | null;
};

type ScopedIndex = {
  index: number;
  forValue: string;
  forCount: number;
};

const matchesScope = (
  entry: ScopedIndex | null,
  value: string,
  count: number,
): entry is ScopedIndex =>
  entry !== null && entry.forValue === value && entry.forCount === count && entry.index < count;

const releaseCaptureSafely = (element: HTMLDivElement | null, pointerId: number): void => {
  if (!element) {
    return;
  }
  try {
    if (element.hasPointerCapture?.(pointerId)) {
      element.releasePointerCapture?.(pointerId);
    }
  } catch {
    // Ignore synthetic test pointer cleanup failures.
  }
};

const resolveKeyboardTarget = (
  key: string,
  restIndex: number,
  count: number,
  disabledStops: readonly boolean[],
): number | null | undefined => {
  if (key === "ArrowRight" || key === "ArrowUp")
    return findNextEnabled(restIndex, 1, disabledStops);
  if (key === "ArrowLeft" || key === "ArrowDown")
    return findNextEnabled(restIndex, -1, disabledStops);
  if (key === "Home") return findNextEnabled(-1, 1, disabledStops);
  if (key === "End") return findNextEnabled(count, -1, disabledStops);
  return undefined;
};

function StepTrackSvg({
  animator,
  gradientId,
  trackWidth,
  fills,
  stopCount,
  restIndex,
}: {
  animator: StepTrackAnimator;
  gradientId: string;
  trackWidth: number;
  fills: readonly StepTrackSliderFill[];
  stopCount: number;
  restIndex: number;
}): ReactElement {
  const initialCx = centerFor(restIndex, stopCount, trackWidth);
  const initialBounds = thumbBounds(initialCx, 0, trackWidth);
  const initialFillWidth = Math.min(trackWidth, initialBounds.right + EDGE_PAD);
  const initialFillStrength = fillStrengthFor(restIndex, stopCount);
  const blendFills = fills.length > 1;

  return (
    <svg
      aria-hidden="true"
      width={trackWidth}
      height={TRACK_HEIGHT}
      viewBox={`0 0 ${trackWidth} ${TRACK_HEIGHT}`}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      <defs>
        {fills.map((fill, index) => (
          <linearGradient
            // The fills list maps 1:1 to stop indices for smooth cross-fade blending.
            // react-doctor-disable-next-line react-doctor/no-array-index-as-key
            key={`${fill.from}-${fill.to}-${index}`}
            id={`${gradientId}-fill-${index}`}
            x1="0"
            y1="0"
            x2="1"
            y2="0"
          >
            <stop offset="0%" stopColor={fill.from} />
            <stop offset="100%" stopColor={fill.to} />
          </linearGradient>
        ))}
      </defs>
      {fills.map((fill, index) => (
        <rect
          // The fills list maps 1:1 to stop indices for smooth cross-fade blending.
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key
          key={`${fill.from}-${fill.to}-${index}`}
          ref={(node) => {
            animator.nodes.fillRects[index] = node;
          }}
          x={0}
          y={0}
          height={TRACK_HEIGHT}
          rx={TRACK_HEIGHT / 2}
          width={initialFillWidth}
          opacity={
            (blendFills ? Math.max(0, 1 - Math.abs(restIndex - index)) : 1) * initialFillStrength
          }
          fill={`url(#${gradientId}-fill-${index})`}
        />
      ))}
    </svg>
  );
}

function StepTrackOverlay({
  animator,
  trackWidth,
  stops,
  restIndex,
  liveIndex,
  showStreaks,
  renderThumbIcon,
}: {
  animator: StepTrackAnimator;
  trackWidth: number;
  stops: readonly StepTrackSliderStop[];
  restIndex: number;
  liveIndex: number;
  showStreaks: boolean;
  renderThumbIcon: ((stop: StepTrackSliderStop, index: number) => ReactNode) | undefined;
}): ReactElement {
  const activeStop = stops[liveIndex] ?? stops[restIndex];
  return (
    <>
      {showStreaks
        ? SPEED_STREAKS.map((streak, index) => (
            <span
              key={streak.y}
              ref={(node) => {
                animator.nodes.streaks[index] = node;
              }}
              aria-hidden="true"
              className="step-track-streak pointer-events-none absolute left-0 h-[2px] rounded-full opacity-0"
              style={{
                width: `${streak.width}px`,
                top: `${TRACK_HEIGHT / 2 + streak.y - 1}px`,
              }}
            />
          ))
        : null}

      <div
        ref={(node) => {
          animator.nodes.thumb = node;
        }}
        aria-hidden="true"
        className="step-track-thumb pointer-events-none absolute left-0 flex items-center justify-center rounded-full"
        style={{ top: `${EDGE_PAD}px`, height: `${THUMB_HEIGHT}px` }}
      >
        {renderThumbIcon && activeStop ? (
          <span
            ref={(node) => {
              animator.nodes.mark = node;
            }}
            className="inline-flex items-center justify-center"
          >
            {renderThumbIcon(activeStop, liveIndex)}
          </span>
        ) : null}
      </div>

      {stops.map((stop, index) => (
        <span
          key={stop.value}
          aria-hidden="true"
          className="absolute top-3 flex w-0 flex-col items-center"
          style={{ left: centerFor(index, stops.length, trackWidth) }}
        >
          <span
            ref={(node) => {
              animator.nodes.ticks[index] = node;
            }}
            className="pointer-events-none size-1 rounded-full"
          />
          <span
            data-stop={index}
            title={stop.description ?? stop.label}
            className={cn(
              "mt-4 whitespace-nowrap text-[11px] leading-4",
              index % 2 === 1 && "group-data-[stagger]/slider:mt-8",
              liveIndex === index ? "font-semibold text-foreground" : "text-muted-foreground",
              stop.disabled && "opacity-50",
            )}
          >
            {stop.label}
          </span>
        </span>
      ))}
    </>
  );
}

export type StepTrackSliderProps = {
  stops: readonly StepTrackSliderStop[];
  value: string;
  fills: readonly StepTrackSliderFill[];
  ariaLabel: string;
  ariaDescribedBy?: string | undefined;
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  renderThumbIcon?: ((stop: StepTrackSliderStop, index: number) => ReactNode) | undefined;
  onChange: (value: string) => Promise<void> | void;
  onActiveStopChange?: ((stop: StepTrackSliderStop, index: number) => void) | undefined;
  sliderRef?: ((element: HTMLDivElement | null) => void) | undefined;
};

export function StepTrackSlider({
  stops,
  value,
  fills,
  ariaLabel,
  ariaDescribedBy,
  disabled = false,
  busy = false,
  renderThumbIcon,
  onChange,
  onActiveStopChange,
  sliderRef,
}: StepTrackSliderProps): ReactElement {
  const gradientId = useId().replace(/:/g, "");
  const count = stops.length;
  const selectedIndex = Math.max(
    0,
    stops.findIndex((stop) => stop.value === value),
  );
  const disabledStops = useMemo(() => stops.map((stop) => stop.disabled === true), [stops]);
  const [requested, setRequested] = useState<ScopedIndex | null>(null);
  const [preview, setPreview] = useState<ScopedIndex | null>(null);
  const [layout, setLayout] = useState(() => layoutTrack(DEFAULT_TRACK_WIDTH, []));
  const trackWidth = layout.width;
  const [animator] = useState(() => createStepTrackAnimator(selectedIndex));

  const restIndex = matchesScope(requested, value, count) ? requested.index : selectedIndex;
  const liveIndex = matchesScope(preview, value, count) ? preview.index : restIndex;
  const interactive = !disabled && count > 1;
  const showStreaks = renderThumbIcon !== undefined;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<PointerSession | null>(null);

  useEffect(() => () => animator.destroy(), [animator]);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const labels = container.querySelectorAll<HTMLElement>("[data-stop]");
    const measure = () => {
      if (!container.clientWidth) return;
      const next = layoutTrack(
        container.clientWidth,
        Array.from(labels, (label) => label.offsetWidth),
      );
      animator.setTrackWidth(next.width);
      setLayout(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, [animator, stops]);

  useLayoutEffect(() => {
    animator.sync({
      stops,
      fills,
      showStreaks,
      restIndex,
      selectedIndex,
      onArrive: (index) => {
        setPreview({ index, forValue: value, forCount: count });
        const stop = stops[index];
        if (stop) {
          onActiveStopChange?.(stop, index);
        }
      },
    });
  }, [
    animator,
    count,
    fills,
    showStreaks,
    onActiveStopChange,
    restIndex,
    selectedIndex,
    stops,
    value,
  ]);

  const setCombinedRef = useCallback(
    (node: HTMLDivElement | null) => {
      trackRef.current = node;
      sliderRef?.(node);
    },
    [sliderRef],
  );

  const commitIndex = useCallback(
    (targetIndex: number | null) => {
      if (targetIndex === null) {
        return;
      }
      const nextStop = stops[targetIndex];
      if (!nextStop || nextStop.disabled) {
        return;
      }
      animator.settleTo(targetIndex);
      if (nextStop.value === value) {
        setRequested(null);
        setPreview(null);
        return;
      }
      const pending: ScopedIndex = { index: targetIndex, forValue: value, forCount: count };
      setRequested(pending);
      void Promise.resolve(onChange(nextStop.value)).finally(() => {
        setRequested((current) => (current === pending ? null : current));
        setPreview((current) => (matchesScope(current, value, count) ? null : current));
      });
    },
    [animator, count, onChange, stops, value],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const element = trackRef.current;
    if (!interactive || event.button !== 0 || !element) {
      return;
    }
    event.preventDefault();
    element.focus();
    const rect = element.getBoundingClientRect();
    animator.setTrackWidth(rect.width);
    pointerRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      trackLeft: rect.left,
      trackWidth: animator.getTrackWidth(),
      dragging: false,
      labelIndex:
        event.target instanceof HTMLElement && event.target.dataset.stop
          ? Number(event.target.dataset.stop)
          : null,
    };
    try {
      element.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic test pointers without active browser pointer capture.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const session = pointerRef.current;
    if (!interactive || !session || session.pointerId !== event.pointerId) {
      return;
    }
    if (!session.dragging) {
      if (Math.abs(event.clientX - session.startX) < DRAG_THRESHOLD_PX) {
        return;
      }
      session.dragging = true;
      animator.beginDrag();
    }
    animator.moveDrag(valueAt(event.clientX - session.trackLeft, count, session.trackWidth));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const session = pointerRef.current;
    if (!session || session.pointerId !== event.pointerId) {
      return;
    }
    pointerRef.current = null;
    releaseCaptureSafely(trackRef.current, event.pointerId);
    if (session.dragging) {
      commitIndex(nearestEnabled(Math.round(animator.endDrag()), disabledStops));
      return;
    }
    const target = nearestEnabled(
      session.labelIndex ??
        Math.round(valueAt(event.clientX - session.trackLeft, count, session.trackWidth)),
      disabledStops,
    );
    commitIndex(target);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const session = pointerRef.current;
    if (!session || session.pointerId !== event.pointerId) {
      return;
    }
    pointerRef.current = null;
    releaseCaptureSafely(trackRef.current, event.pointerId);
    if (session.dragging) {
      setPreview(null);
      animator.cancelDrag(restIndex);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!interactive) {
      return;
    }
    const target = resolveKeyboardTarget(event.key, restIndex, count, disabledStops);
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    commitIndex(target);
  };

  return (
    <div ref={containerRef}>
      <div
        ref={setCombinedRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={restIndex}
        aria-valuetext={stops[restIndex]?.label ?? value}
        aria-description={stops[restIndex]?.description}
        aria-disabled={disabled}
        aria-busy={busy}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleKeyDown}
        style={{ marginLeft: layout.left, marginRight: layout.right }}
        data-stagger={layout.stagger ? "" : undefined}
        className={cn(
          "step-track-slider group/slider relative h-12 focus-visible:outline-none data-[stagger]:h-16",
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        )}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 rounded-full bg-(--step-track-shell) ring-1 ring-(--step-track-line) group-focus-visible/slider:ring-2 group-focus-visible/slider:ring-ring group-focus-visible/slider:ring-offset-1 group-focus-visible/slider:ring-offset-popover"
          style={{ height: TRACK_HEIGHT }}
        />
        <StepTrackSvg
          animator={animator}
          gradientId={gradientId}
          trackWidth={trackWidth}
          fills={fills}
          stopCount={count}
          restIndex={restIndex}
        />
        <StepTrackOverlay
          animator={animator}
          trackWidth={trackWidth}
          stops={stops}
          restIndex={restIndex}
          liveIndex={liveIndex}
          showStreaks={showStreaks}
          renderThumbIcon={renderThumbIcon}
        />
      </div>
    </div>
  );
}
