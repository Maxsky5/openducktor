import type { Effect } from "effect";

/** Groups no publications, for live-state tests without a runner link or server queues. */
export const unbatchedPublications = <A, E>(publications: Effect.Effect<A, E>) => publications;
