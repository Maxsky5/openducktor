import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The label of a transcript skeleton that leaves as the rows of its transcript come in, or null.
 * The platform renders the leaving skeleton behind the rows for `exitMs` and fades it out, so the
 * swap shows no empty frame. Only a skeleton that showed in full, `shownMs` after it came, leaves
 * this way; a skeleton that did not show yet, or that left the screen with a hidden view, goes at
 * once. A failure, an empty session, and
 * reduced motion swap at once too.
 */
export function useTranscriptSkeletonExit({
  skeletonLabel,
  rowsShow,
  shownMs,
  exitMs,
  reducedMotion,
}: {
  /** The label of the skeleton that shows, or null when the transcript shows its content. */
  skeletonLabel: string | null;
  /** True when the content that replaces the skeleton is rows. */
  rowsShow: boolean;
  shownMs: number;
  exitMs: number;
  reducedMotion: boolean;
}): string | null {
  const [exitingLabel, setExitingLabel] = useState<string | null>(null);
  const shownRef = useRef<{ label: string; at: number } | null>(null);
  // A hidden `<Activity>` runs this cleanup. A skeleton that left the screen is gone, so a return
  // after the rows came shows them at once, and a skeleton that still waits starts its delay again.
  useLayoutEffect(
    () => () => {
      shownRef.current = null;
    },
    [],
  );
  // A layout effect, so the leaving skeleton paints in the same frame as the first rows.
  useLayoutEffect(() => {
    if (skeletonLabel !== null) {
      shownRef.current = { label: skeletonLabel, at: shownRef.current?.at ?? Date.now() };
      return;
    }
    const shown = shownRef.current;
    shownRef.current = null;
    if (shown && rowsShow && !reducedMotion && Date.now() - shown.at >= shownMs) {
      setExitingLabel(shown.label);
    }
  }, [reducedMotion, rowsShow, shownMs, skeletonLabel]);
  // A timer ends the leave, so a hidden view does not keep it.
  useEffect(() => {
    if (exitingLabel === null) return;
    const timer = setTimeout(() => setExitingLabel(null), exitMs);
    return () => clearTimeout(timer);
  }, [exitMs, exitingLabel]);
  return exitingLabel;
}
