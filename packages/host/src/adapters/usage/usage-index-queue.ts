import type { RuntimeKind } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { errorMessage } from "../../effect/host-errors";
import { usagePreparingProgress } from "./usage-index-progress";
import type { UsageIndexReader } from "./usage-index-read";
import type { createUsageRateCatalog } from "./usage-rate-catalog";
import type { UsageIndexReadInput, UsageIndexReply } from "./usage-worker-protocol";

const sameRuntimeSet = (left: readonly RuntimeKind[], right: readonly RuntimeKind[]): boolean =>
  left.length === right.length && left.every((runtime) => right.includes(runtime));

const matchesRuntimeSet = (
  expected: readonly RuntimeKind[],
  input: Pick<UsageIndexReadInput, "runtimes" | "enabledRuntimes">,
): boolean =>
  sameRuntimeSet(expected, input.enabledRuntimes) &&
  input.runtimes.every((runtime) => expected.includes(runtime));

/**
 * The requests of the index worker. Reads run one at a time, in arrival order. After a read that
 * skipped history, a catch-up parses that history in the background until a new read arrives or
 * the enabled runtime set changes.
 */
export const createUsageIndexQueue = ({
  index,
  rates,
  reply,
}: {
  index: Pick<
    UsageIndexReader,
    "isFirstRead" | "stopParsing" | "needsCatchUp" | "read" | "catchUp"
  >;
  rates: Pick<ReturnType<typeof createUsageRateCatalog>, "current">;
  reply: (message: UsageIndexReply) => void;
}) => {
  let activeRequestId: number | null = null;
  let activeInput: Pick<UsageIndexReadInput, "runtimes" | "enabledRuntimes"> | null = null;
  const cancelled = new Set<number>();
  let queue: Promise<void> = Promise.resolve();
  /** Reads that wait in the queue. A waiting read stops the catch-up. */
  let waiting = 0;
  /** The input of the last read that skipped history, until the catch-up parses it. */
  let catchUp: UsageIndexReadInput | null = null;
  let catchingUp = false;
  /** Authoritative enabled runtimes reported by settings updates, never overwritten by reads. */
  let authoritativeEnabledRuntimes: readonly RuntimeKind[] | null = null;
  /** Bumped when authoritative enabled runtimes change so active catch-up stops cleanly. */
  let runtimeSetGeneration = 0;

  /** Tells the adapter when the worker has nothing to do, so its idle stop never cuts work. */
  const settle = () => {
    if (activeRequestId === null && waiting === 0 && catchUp === null && !catchingUp)
      reply({ kind: "idle" });
  };

  const isRetiredInput = (
    input: Pick<UsageIndexReadInput, "runtimes" | "enabledRuntimes">,
  ): boolean =>
    authoritativeEnabledRuntimes !== null &&
    !matchesRuntimeSet(authoritativeEnabledRuntimes, input);

  /**
   * Parses the history that the last read skipped, in the background, so the next range or
   * runtime reads fast. A new read or a runtime-settings change stops it.
   */
  const runCatchUp = () => {
    queue = queue.then(async () => {
      const queued = catchUp;
      if (!queued || waiting > 0) return;
      catchUp = null;
      const runtimes = authoritativeEnabledRuntimes ?? queued.enabledRuntimes;
      if (runtimes.length === 0) {
        settle();
        return;
      }
      const input: UsageIndexReadInput = { ...queued, enabledRuntimes: runtimes };
      if (!index.needsCatchUp(input)) {
        settle();
        return;
      }
      const generation = runtimeSetGeneration;
      catchingUp = true;
      const isStopped = () => waiting > 0 || runtimeSetGeneration !== generation;
      const exit = await Effect.runPromiseExit(
        rates
          .current()
          .pipe(
            Effect.flatMap((pricing) =>
              isStopped() ? Effect.void : index.catchUp({ input, pricing, isStopped }),
            ),
          ),
      );
      catchingUp = false;
      // A read that the catch-up needs will meet the same failure and report it.
      if (Exit.isFailure(exit))
        console.error("Usage history catch-up failed", Cause.squash(exit.cause));
      else if (waiting > 0) {
        const updatedRuntimes = authoritativeEnabledRuntimes ?? input.enabledRuntimes;
        catchUp =
          updatedRuntimes.length > 0 ? { ...input, enabledRuntimes: updatedRuntimes } : null;
      } else if (runtimeSetGeneration !== generation) {
        const updatedRuntimes = authoritativeEnabledRuntimes ?? [];
        if (updatedRuntimes.length > 0) {
          const nextInput: UsageIndexReadInput = { ...input, enabledRuntimes: updatedRuntimes };
          if (index.needsCatchUp(nextInput)) {
            catchUp = nextInput;
            runCatchUp();
            return;
          }
        }
      }
      settle();
    });
  };

  const runRead = async (requestId: number, input: UsageIndexReadInput) => {
    const isCancelled = () => cancelled.has(requestId);
    const isRetired = () => isRetiredInput(input);
    if (isCancelled() || isRetired()) {
      reply({ kind: "cancelled", requestId });
      if (isRetired()) catchUp = null;
      return;
    }
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const first = yield* index.isFirstRead();
        if (isRetired()) return null;
        // A first read can take a minute. Clients show it at once, before the rates and the
        // history search.
        if (first) reply({ kind: "progress", requestId, progress: usagePreparingProgress() });
        const pricing = yield* rates.current();
        if (isRetired()) return null;
        return yield* index.read({
          input,
          pricing,
          first,
          isCancelled,
          isRetired,
          onProgress: (progress) => reply({ kind: "progress", requestId, progress }),
        });
      }),
    );
    // The index and the parsers give their failures the message for the user.
    if (Exit.isFailure(exit)) {
      reply({ kind: "error", requestId, message: errorMessage(Cause.squash(exit.cause)) });
      return;
    }
    // A canceled or retired read commits what it finished, and never answers with a stale report.
    if (isCancelled() || isRetired() || exit.value === null) {
      reply({ kind: "cancelled", requestId });
      if (isRetired()) catchUp = null;
      return;
    }
    reply({ kind: "result", requestId, result: exit.value });
    const effectiveEnabled = authoritativeEnabledRuntimes ?? input.enabledRuntimes;
    const catchUpInput: UsageIndexReadInput = { ...input, enabledRuntimes: effectiveEnabled };
    catchUp = effectiveEnabled.length > 0 && index.needsCatchUp(catchUpInput) ? catchUpInput : null;
  };

  return {
    read: (requestId: number, input: UsageIndexReadInput) => {
      if (isRetiredInput(input)) {
        reply({ kind: "cancelled", requestId });
        settle();
        return;
      }
      waiting++;
      // A read goes first: the catch-up stops claiming parse jobs.
      if (catchingUp) index.stopParsing();
      queue = queue.then(async () => {
        waiting--;
        activeRequestId = requestId;
        activeInput = input;
        try {
          await runRead(requestId, input);
        } catch (cause) {
          reply({ kind: "error", requestId, message: errorMessage(cause) });
        } finally {
          activeRequestId = null;
          activeInput = null;
          cancelled.delete(requestId);
          if (catchUp !== null) runCatchUp();
          else settle();
        }
      });
    },

    cancel: (requestId: number) => {
      cancelled.add(requestId);
      if (requestId === activeRequestId) index.stopParsing();
    },

    setEnabledRuntimes: (runtimes: readonly RuntimeKind[]) => {
      const next = [...runtimes];
      if (
        authoritativeEnabledRuntimes !== null &&
        sameRuntimeSet(authoritativeEnabledRuntimes, next)
      )
        return;
      authoritativeEnabledRuntimes = next;
      runtimeSetGeneration++;
      if (catchUp !== null) {
        if (next.length === 0) catchUp = null;
        else {
          const nextInput: UsageIndexReadInput = {
            ...catchUp,
            enabledRuntimes: next,
          };
          catchUp = index.needsCatchUp(nextInput) ? nextInput : null;
        }
      }
      const retiresActive = activeInput !== null && !matchesRuntimeSet(next, activeInput);
      if (catchingUp || retiresActive) index.stopParsing();
      else settle();
    },
  };
};
