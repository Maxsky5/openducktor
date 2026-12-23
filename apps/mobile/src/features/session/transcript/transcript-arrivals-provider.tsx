import { type PropsWithChildren, type ReactElement, useState } from "react";
import { type ArrivalInput, startArrivals, trackArrivals } from "./transcript-arrivals";
import { TranscriptArrivalsContext } from "./transcript-arrivals-context";

/** Tracks the rows that come live in one transcript, for every list of it. */
export function TranscriptArrivalsProvider({
  children,
  ...input
}: PropsWithChildren<ArrivalInput>): ReactElement {
  const [tracker, setTracker] = useState(() => startArrivals(input));
  const next = trackArrivals(tracker, input);
  if (next !== tracker) setTracker(next);
  return <TranscriptArrivalsContext value={next.arrivals}>{children}</TranscriptArrivalsContext>;
}
