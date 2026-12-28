import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Context, Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { createQueuePersistence } from "./agent-message-queue-persistence";

/** A fact transaction collects publications and runtime calls for the caller to run after commit. */
const FactPublications = Context.Reference<Effect.Effect<void, HostError>[] | null>(
  "openducktor/FactPublications",
  { defaultValue: () => null },
);
export const afterFactCommit = (work: Effect.Effect<void, HostError>) =>
  Effect.flatMap(FactPublications, (publications) => {
    if (!publications) return work;
    publications.push(work);
    return Effect.void;
  });

/** Take the queue gate before starting the transaction. Only the winning writer schedules work. */
export const createSessionFactCommit =
  (
    reconcile: ReturnType<typeof createQueuePersistence>["reconcile"],
    committed: (fact: SessionFact) => void,
  ) =>
  (
    fact: SessionFact,
    write: Effect.Effect<void, HostError>,
    commit: (changes: Effect.Effect<void, HostError>) => Effect.Effect<unknown, HostError>,
  ) =>
    Effect.gen(function* () {
      const publications: Effect.Effect<void, HostError>[] = [];
      yield* reconcile(fact, (queue) =>
        commit(
          write.pipe(Effect.andThen(queue), Effect.provideService(FactPublications, publications)),
        ),
      );
      committed(fact);
      return publications;
    });
