import type { RuntimeKind } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { errorMessage } from "../../effect/host-errors";
import { usagePreparingProgress } from "./usage-index-progress";
import { toPublicUsageSource } from "./usage-locations";
import type { UsageIndexReader } from "./usage-index-read";
import type { createUsageRateCatalog } from "./usage-rate-catalog";
import { matchesRuntimeSet, sameNullableStringSet, sameRuntimeSet } from "./usage-runtime-settings";
import type { UsageIndexReadInput, UsageIndexReply } from "./usage-worker-protocol";

type PendingRead = {
  requestId: number;
  input: UsageIndexReadInput;
  /** Permanent latch set when a runtime settings change stops or retires this read. */
  retired: boolean;
};

/**
 * The requests of the index worker. Reads run one at a time, in arrival order. After a read that
 * skipped history, a catch-up parses that history in the background until a new read arrives or
 * the enabled runtime set changes.
 */
export const createUsageIndexQueue = ({
  index,
  rates,
  reply,
  initialEnabledRuntimes = null,
  initialEnabledSourceIds = null,
}: {
  index: Pick<
    UsageIndexReader,
    "isFirstRead" | "stopParsing" | "needsCatchUp" | "read" | "catchUp"
  >;
  rates: Pick<ReturnType<typeof createUsageRateCatalog>, "current">;
  reply: (message: UsageIndexReply) => void;
  initialEnabledRuntimes?: readonly RuntimeKind[] | null;
  initialEnabledSourceIds?: readonly string[] | null;
}) => {
  let activeRead: PendingRead | null = null;
  const pendingReads = new Set<PendingRead>();
  const cancelled = new Set<number>();
  let queue: Promise<void> = Promise.resolve();
  /** Reads that wait in the queue. A waiting read stops the catch-up. */
  let waiting = 0;
  /** The input of the last read that skipped history, until the catch-up parses it. */
  let catchUp: UsageIndexReadInput | null = null;
  let catchingUp = false;
  /** Authoritative enabled runtimes pushed by the host adapter via init and setEnabledRuntimes. */
  let authoritativeEnabledRuntimes: readonly RuntimeKind[] | null = initialEnabledRuntimes
    ? [...initialEnabledRuntimes]
    : null;
  let authoritativeEnabledSourceIds: readonly string[] | null = initialEnabledSourceIds
    ? [...initialEnabledSourceIds]
    : null;
  /** Incremented whenever `authoritativeEnabledRuntimes` or `authoritativeEnabledSourceIds` changes so in-flight catch-up stops. */
  let runtimeGeneration = 0;

  /** Tells the adapter when the worker has nothing to do, so its idle stop never cuts work. */
  const settle = () => {
    if (activeRead === null && waiting === 0 && catchUp === null && !catchingUp)
      reply({ kind: "idle" });
  };

  /** Resolves the next catch-up input for the current enabled runtimes/sources, or null when none is needed. */
  const nextCatchUpFor = (base: UsageIndexReadInput): UsageIndexReadInput | null => {
    const enabledRuntimes = authoritativeEnabledRuntimes ?? base.enabledRuntimes;
    if (enabledRuntimes.length === 0) return null;
    const enabledSourceIds = authoritativeEnabledSourceIds ?? base.enabledSourceIds;
    if (
      authoritativeEnabledSourceIds !== null &&
      !authoritativeEnabledSourceIds.every((id) => base.enabledSources.some((s) => s.id === id))
    ) {
      return null;
    }
    const candidate: UsageIndexReadInput = {
      ...base,
      enabledRuntimes,
    };
    if (enabledSourceIds) {
      candidate.enabledSourceIds = enabledSourceIds;
    }
    return index.needsCatchUp(candidate) ? candidate : null;
  };

  /**
   * Applies a new enabled runtime/source set and permanently retires any queued or active read that does
   * not match it. Returns whether the set changed and whether the active read was newly retired.
   */
  const applyEnabledRuntimes = (
    runtimes: readonly RuntimeKind[],
    sourceIds?: readonly string[],
  ) => {
    const next = [...runtimes];
    const nextSources = sourceIds ? [...sourceIds] : null;
    if (
      authoritativeEnabledRuntimes !== null &&
      sameRuntimeSet(authoritativeEnabledRuntimes, next) &&
      sameNullableStringSet(authoritativeEnabledSourceIds, nextSources)
    ) {
      return { changed: false, newlyRetiredActive: false };
    }
    authoritativeEnabledRuntimes = next;
    authoritativeEnabledSourceIds = nextSources;
    runtimeGeneration += 1;
    if (catchUp !== null) catchUp = nextCatchUpFor(catchUp);
    let newlyRetiredActive = false;
    for (const entry of pendingReads) {
      if (!entry.retired) {
        entry.retired = true;
        if (entry === activeRead) newlyRetiredActive = true;
      }
    }
    return { changed: true, newlyRetiredActive };
  };

  /**
   * Parses the history that the last read skipped, in the background, so the next range or
   * runtime reads fast. A new read or a runtime-settings change stops it.
   */
  const runCatchUp = () => {
    queue = queue.then(async () => {
      const queued = catchUp;
      if (!queued || waiting > 0) return;
      catchUp = null;
      const input = nextCatchUpFor(queued);
      if (!input) {
        settle();
        return;
      }
      const generation = runtimeGeneration;
      catchingUp = true;
      const isStopped = () => waiting > 0 || runtimeGeneration !== generation;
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
      else if (waiting > 0) catchUp = nextCatchUpFor(input);
      else if (runtimeGeneration !== generation) {
        const nextInput = nextCatchUpFor(input);
        if (nextInput) {
          catchUp = nextInput;
          runCatchUp();
          return;
        }
      }
      settle();
    });
  };

  const runRead = async (entry: PendingRead) => {
    const { requestId, input } = entry;
    const isCancelled = () => cancelled.has(requestId);
    const isRetired = () => entry.retired;
    if (isRetired()) {
      reply({ kind: "retired", requestId });
      return;
    }
    if (isCancelled()) {
      reply({ kind: "cancelled", requestId });
      return;
    }
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const first = yield* index.isFirstRead();
        if (isRetired()) return { kind: "retired" as const };
        // A first read can take a minute. Clients show it at once, before the rates and the
        // history search.
        if (first) {
          reply({
            kind: "progress",
            requestId,
            progress: usagePreparingProgress(
              Date.now,
              input.enabledSources.map(toPublicUsageSource),
            ),
          });
        }
        const pricing = yield* rates.current();
        if (isRetired()) return { kind: "retired" as const };
        return yield* index.read({
          input,
          pricing,
          first,
          isCancelled,
          isRetired,
          onProgress: (progress) => {
            if (!isRetired()) reply({ kind: "progress", requestId, progress });
          },
        });
      }),
    );
    if (isRetired()) {
      reply({ kind: "retired", requestId });
      return;
    }
    // The index and the parsers give their failures the message for the user.
    if (Exit.isFailure(exit)) {
      reply({ kind: "error", requestId, message: errorMessage(Cause.squash(exit.cause)) });
      return;
    }
    if (exit.value.kind === "retired") {
      reply({ kind: "retired", requestId });
      return;
    }
    // A canceled read commits what it finished, but its caller no longer waits for it.
    reply(
      isCancelled()
        ? { kind: "cancelled", requestId }
        : { kind: "result", requestId, result: exit.value.figures },
    );
    catchUp = nextCatchUpFor(input);
  };

  return {
    read: (requestId: number, input: UsageIndexReadInput) => {
      if (authoritativeEnabledRuntimes === null) {
        authoritativeEnabledRuntimes = [...input.enabledRuntimes];
        authoritativeEnabledSourceIds = input.enabledSourceIds ? [...input.enabledSourceIds] : null;
      }
      if (!matchesRuntimeSet(authoritativeEnabledRuntimes, input, authoritativeEnabledSourceIds)) {
        reply({ kind: "retired", requestId });
        settle();
        return;
      }
      const entry: PendingRead = { requestId, input, retired: false };
      pendingReads.add(entry);
      waiting++;
      // A read goes first: the catch-up stops claiming parse jobs.
      if (catchingUp) index.stopParsing();
      queue = queue.then(async () => {
        waiting--;
        activeRead = entry;
        try {
          await runRead(entry);
        } catch (cause) {
          reply({ kind: "error", requestId, message: errorMessage(cause) });
        } finally {
          pendingReads.delete(entry);
          activeRead = null;
          cancelled.delete(requestId);
          if (catchUp !== null) runCatchUp();
          else settle();
        }
      });
    },

    cancel: (requestId: number) => {
      cancelled.add(requestId);
      if (activeRead?.requestId === requestId) index.stopParsing();
    },

    setEnabledRuntimes: (runtimes: readonly RuntimeKind[], sourceIds?: readonly string[]) => {
      const { changed, newlyRetiredActive } = applyEnabledRuntimes(runtimes, sourceIds);
      if (!changed) return;
      if (catchingUp || newlyRetiredActive) index.stopParsing();
      else settle();
    },
  };
};
