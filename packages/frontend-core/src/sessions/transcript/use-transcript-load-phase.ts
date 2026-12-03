import { useMemo, useState } from "react";
import { advanceLoadPhase, initialLoadPhase, type TranscriptWait } from "./transcript-load-phase";

/** What the transcript shows: its content, or its skeleton while it waits. */
export type TranscriptLoadView = { kind: "content" } | { kind: "skeleton"; label: string };

type TranscriptLoadPhase = {
  view: TranscriptLoadView;
  /**
   * The time when rows last came after a load of the session, or null. Each change reveals the
   * rows once. Rows that the app has, also when they take a frame to build, do not change it.
   */
  revealedAt: number | null;
};

const CONTENT_VIEW: TranscriptLoadView = Object.freeze({ kind: "content" });

/**
 * The load phase of a transcript, from its `wait` (see `readTranscriptWait`). While the
 * transcript waits, it shows its skeleton, which each platform shows late so a fast load shows
 * none. Rows show in the frame that they come. Rows that come after a load of the session reveal
 * once (`revealedAt`). A failure shows its notice at once. A new `loadKey`, such as another
 * session, starts again. Desktop, web, and mobile use this one rule.
 */
export function useTranscriptLoadPhase({
  loadKey,
  wait,
}: {
  loadKey: string | null;
  wait: TranscriptWait;
}): TranscriptLoadPhase {
  const [stored, setStored] = useState(() => initialLoadPhase(loadKey, wait));
  const state = advanceLoadPhase(stored, { loadKey, wait, now: Date.now() });
  if (state !== stored) setStored(state);
  const label = wait.kind === "pending" ? wait.label : null;
  const view = useMemo<TranscriptLoadView>(
    () => (label === null ? CONTENT_VIEW : { kind: "skeleton", label }),
    [label],
  );
  return { view, revealedAt: state.revealedAt };
}
