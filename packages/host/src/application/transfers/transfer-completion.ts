import type { TransferMove } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { errorMessage } from "../../effect/host-errors";
import { problem } from "./transfer-problem";

type Step = Effect.Effect<void, Error>;

/** Once ownership is decided, neither notifications nor cleanup can undo it or strand held work. */
export function completeTransfer(
  move: TransferMove,
  steps: {
    publishOwner: Step;
    activate: Step;
    publishProgress: Step;
    cleanup: Step;
    release: Effect.Effect<void>;
  },
) {
  return Effect.gen(function* () {
    if (move.decision === "committed") {
      const failures = move.problem ? [move.problem.cause] : [];
      for (const step of [steps.publishOwner, steps.activate]) {
        const outcome = yield* Effect.exit(step);
        if (Exit.isFailure(outcome)) failures.push(errorMessage(Cause.squash(outcome.cause)));
      }
      if (failures.length)
        move.problem = problem(
          "Session recovery",
          failures.join("\n"),
          "Reconnect the target runner and reopen the affected sessions.",
        );
    }
    const report = Effect.gen(function* () {
      const published = yield* Effect.exit(steps.publishProgress);
      yield* steps.cleanup;
      if (Exit.isFailure(published)) return yield* Effect.failCause(published.cause);
    });
    const [reported] = yield* Effect.all([Effect.exit(report), steps.release], { concurrency: 2 });
    if (Exit.isFailure(reported)) return yield* Effect.failCause(reported.cause);
  });
}
