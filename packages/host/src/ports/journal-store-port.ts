import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Context, Effect } from "effect";
import type { HostError } from "../effect/host-errors";

export type JournalStorePort = {
  append(fact: SessionFact): Effect.Effect<number, HostError>;
  lastCursor(): Effect.Effect<number, HostError>;
  readAfter(
    cursor: number,
    limit: number,
  ): Effect.Effect<{ lastCursor: number; rows: { cursor: number; factJson: string }[] }, HostError>;
  prune(cursor: number): Effect.Effect<void, HostError>;
};

export type SessionFactCommitPort = {
  applied(runnerId: string): Effect.Effect<number, HostError>;
  commit(
    runnerId: string,
    cursor: number,
    write: Effect.Effect<void, HostError>,
  ): Effect.Effect<number, HostError>;
};

/** A journal preflight reads the preceding committed turns. Waiting for its own cursor would deadlock. */
export const VerifyingJournalEvidence = Context.Reference<boolean>(
  "openducktor/VerifyingJournalEvidence",
  { defaultValue: () => false },
);
