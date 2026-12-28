import {
  type CSSProperties,
  memo,
  type ReactElement,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BORDER_RAY_DEFAULT_LENGTH_RATIO,
  BORDER_RAY_DEFAULT_STROKE_WIDTH,
  BORDER_RAY_TURN_DURATION_MS,
  type BorderRaySize,
  computeBorderRayGeometry,
  DEFAULT_BORDER_RAY_SIZE,
} from "@/components/ui/border-ray-model";
import { documentVisibility } from "@/features/session-navigation/document-visibility";

type BorderRayProps = {
  color?: string;
  strokeWidth?: number;
  rayLengthRatio?: number;
};

type BorderRayStyle = CSSProperties & { "--odt-border-ray-color"?: string };

type BorderRayAnimationPair = {
  bar: Animation;
  path: Animation;
};

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function parseCssLength(
  rawValue: string,
  containerWidth: number,
  containerHeight: number,
  fallback: number,
): number {
  const token = rawValue.split(/\s|\//).find((part) => part.length > 0) ?? rawValue;
  const numeric = Number.parseFloat(token);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }

  if (token.endsWith("%")) {
    return (Math.min(containerWidth, containerHeight) * numeric) / 100;
  }

  return numeric;
}

function readBorderRaySize(host: HTMLElement): BorderRaySize {
  // The layout size ignores the transforms of the ancestors, so a scaled ancestor keeps the ray
  // on the border.
  const width = Math.max(host.offsetWidth, 1);
  const height = Math.max(host.offsetHeight, 1);
  const style = getComputedStyle(host);
  const radius = Math.max(parseCssLength(style.borderTopLeftRadius, width, height, 12), 0);
  const borderWidth = Math.max(parseCssLength(style.borderTopWidth, width, height, 1), 0);

  return { width, height, radius, borderWidth };
}

function areBorderRaySizesClose(left: BorderRaySize, right: BorderRaySize): boolean {
  return (
    Math.abs(left.width - right.width) < 0.25 &&
    Math.abs(left.height - right.height) < 0.25 &&
    Math.abs(left.radius - right.radius) < 0.25 &&
    Math.abs(left.borderWidth - right.borderWidth) < 0.1
  );
}

/**
 * A ray that runs around the border of its parent. Each edge slides a pure rectangular clipping
 * window over a static counter-translating SVG stroke path, so the compositor runs the ray with
 * exact subpixel geometry and zero per-frame offscreen `clip-path` GPU render passes.
 */
export const BorderRay = memo(function BorderRay({
  color,
  strokeWidth = BORDER_RAY_DEFAULT_STROKE_WIDTH,
  rayLengthRatio = BORDER_RAY_DEFAULT_LENGTH_RATIO,
}: BorderRayProps): ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const animationsRef = useRef<BorderRayAnimationPair[]>([]);
  const [size, setSize] = useState<BorderRaySize>(DEFAULT_BORDER_RAY_SIZE);

  useLayoutEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host) {
      return;
    }
    const updateFromHost = (): void => {
      const nextSize = readBorderRaySize(host);
      setSize((current) => (areBorderRaySizesClose(current, nextSize) ? current : nextSize));
    };
    // Measure before the first paint, so the ray never shows at the default size.
    updateFromHost();
    const observer = new ResizeObserver(updateFromHost);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(
    () => computeBorderRayGeometry(size, { strokeWidth, rayLengthRatio }),
    [rayLengthRatio, size, strokeWidth],
  );

  // The bars and their counter-translating edge paths share one turn. The animations start before
  // the first paint, so no bar shows at its resting place. A hidden <Activity> runs the cleanup,
  // and the animations pause: a hidden view has no layout box, so the main thread would run them.
  // The next run reuses them.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    if (animationsRef.current.length === 0) {
      const bars = Array.from(root.querySelectorAll<HTMLElement>(".odt-border-ray-bar"));
      const paths = Array.from(root.querySelectorAll<HTMLElement>(".odt-border-ray-path"));
      animationsRef.current = bars.flatMap((bar, index) => {
        const pathEl = paths[index];
        if (!pathEl) {
          return [];
        }
        return [
          {
            bar: bar.animate(null, { iterations: Infinity, easing: "linear" }),
            path: pathEl.animate(null, { iterations: Infinity, easing: "linear" }),
          },
        ];
      });
    }
    const pairs = animationsRef.current;
    const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
    let hasStarted = false;
    const holdStill = (): void => {
      hasStarted = false;
      for (const pair of pairs) {
        pair.bar.pause();
        pair.bar.currentTime = 0;
        pair.path.pause();
        pair.path.currentTime = 0;
      }
    };
    const pauseInPlace = (): void => {
      for (const pair of pairs) {
        pair.bar.pause();
        pair.path.pause();
      }
    };
    const applyMotion = (): void => {
      if (reducedMotion.matches) {
        holdStill();
        return;
      }
      if (documentVisibility.isHidden()) {
        pauseInPlace();
        return;
      }
      if (hasStarted) {
        for (const pair of pairs) {
          pair.bar.play();
          pair.path.play();
        }
        return;
      }
      hasStarted = true;
      const turnStart = document.timeline.currentTime;
      for (const pair of pairs) {
        pair.bar.play();
        pair.bar.startTime = turnStart;
        pair.path.play();
        pair.path.startTime = turnStart;
      }
    };
    applyMotion();
    reducedMotion.addEventListener("change", applyMotion);
    const unsubscribeVisibility = documentVisibility.subscribe(applyMotion);
    return () => {
      reducedMotion.removeEventListener("change", applyMotion);
      unsubscribeVisibility();
      holdStill();
    };
  }, []);

  // A new size updates the path of each window and its counter-translation while keeping its place
  // in the turn.
  useLayoutEffect(() => {
    animationsRef.current.forEach((pair, index) => {
      const segment = geometry.segments[index];
      // SAFETY: Element.animate creates its animation with a KeyframeEffect.
      const barEffect = pair.bar.effect as KeyframeEffect;
      barEffect.setKeyframes(segment?.keyframes ?? []);
      barEffect.updateTiming({ duration: BORDER_RAY_TURN_DURATION_MS });
      // SAFETY: Element.animate creates its animation with a KeyframeEffect.
      const pathEffect = pair.path.effect as KeyframeEffect;
      pathEffect.setKeyframes(segment?.counterKeyframes ?? []);
      pathEffect.updateTiming({ duration: BORDER_RAY_TURN_DURATION_MS });
    });
  }, [geometry]);

  const rootStyle: BorderRayStyle = {
    left: -geometry.margin,
    top: -geometry.margin,
    width: geometry.width,
    height: geometry.height,
  };
  if (color) {
    rootStyle["--odt-border-ray-color"] = color;
  }

  return (
    <div ref={rootRef} aria-hidden="true" className="odt-border-ray" style={rootStyle}>
      {geometry.segments.map((segment) => (
        <div
          key={segment.edge}
          className="odt-border-ray-segment"
          style={{
            left: segment.stripLeft,
            top: segment.stripTop,
            width: segment.stripWidth,
            height: segment.stripHeight,
          }}
        >
          <span
            className="odt-border-ray-bar"
            style={{ width: segment.barWidth, height: segment.barHeight }}
          >
            <span
              className="odt-border-ray-path"
              style={{ width: segment.stripWidth, height: segment.stripHeight }}
            >
              <svg
                className="odt-border-ray-svg"
                width={segment.stripWidth}
                height={segment.stripHeight}
                viewBox={`${segment.stripLeft} ${segment.stripTop} ${segment.stripWidth} ${segment.stripHeight}`}
              >
                <path d={segment.path} fill="var(--odt-border-ray-color)" />
              </svg>
            </span>
          </span>
        </div>
      ))}
    </div>
  );
});
