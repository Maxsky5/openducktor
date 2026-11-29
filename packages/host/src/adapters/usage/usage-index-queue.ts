import type { RuntimeKind } from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import { errorMessage } from "../../effect/host-errors";
import { usagePreparingProgress } from "./usage-index-progress";
import type { UsageIndexReader } from "./usage-index-read";
import type { createUsageRateCatalog } from "./usage-rate-catalog";
import type { UsageIndexReadInput, UsageIndexReply } from "./usage-worker-protocol";

export const sameRuntimeSet = (
  left: readonly RuntimeKind[],
  right: readonly RuntimeKind[],
): boolean => left.length === right.length && left.every((runtime) => right.includes(runtime));

export const matchesRuntimeSet = (
  expected: readonly RuntimeKind[],
  input: Pick<UsageIndexReadInput, "runtimes" | "enabledRuntimes">,
): boolean =>
  sameRuntimeSet(expected, input.enabledRuntimes) &&
  input.runtimes.every((runtime) => expected.includes(runtime));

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
  initialSettingsVersion = 0,
  initialEnabledRuntimes = null,
}: {
  index: Pick<
    UsageIndexReader,
    "isFirstRead" | "stopParsing" | "needsCatchUp" | "read" | "catchUp"
  >;
  rates: Pick<ReturnType<typeof createUsageRateCatalog>, "current">;
  reply: (message: UsageIndexReply) => void;
  initialSettingsVersion?: number;
  initialEnabledRuntimes?: readonly RuntimeKind[] | null;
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
  /** Current authoritative enabled runtimes, synced by settings saves and current explicit reads. */
  let authoritativeEnabledRuntimes: readonly RuntimeKind[] | null = initialEnabledRuntimes
    ? [...initialEnabledRuntimes]
    : null;
  /** Monotonic version incremented whenever `authoritativeEnabledRuntimes` changes. */
  let settingsVersion = initialSettingsVersion;

  /** Tells the adapter when the worker has nothing to do, so its idle stop never cuts work. */
  const settle = () => {
    if (activeRead === null && waiting === 0 && catchUp === null && !catchingUp)
      reply({ kind: "idle" });
  };

  /**
   * Applies a new enabled runtime set and permanently retires any queued or active read that does
   * not match it. Returns whether the set changed and whether the active read was newly retired.
   */
  const applyEnabledRuntimes = (runtimes: readonly RuntimeKind[]) => {
    const next = [...runtimes];
    if (
      authoritativeEnabledRuntimes !== null &&
      sameRuntimeSet(authoritativeEnabledRuntimes, next)
    ) {
      return { changed: false, newlyRetiredActive: false };
    }
    authoritativeEnabledRuntimes = next;
    settingsVersion += 1;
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
    let newlyRetiredActive = false;
    for (const entry of pendingReads) {
      if (!entry.retired && !matchesRuntimeSet(next, entry.input)) {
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
      const version = settingsVersion;
      catchingUp = true;
      const isStopped = () => waiting > 0 || settingsVersion !== version;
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
      } else if (settingsVersion !== version) {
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

  const runRead = async (entry: PendingRead) => {
    const { requestId, input } = entry;
    const isCancelled = () => cancelled.has(requestId);
    const isRetired = () => entry.retired;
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
    settingsVersion: () => settingsVersion,

    read: (requestId: number, input: UsageIndexReadInput) => {
      if (authoritativeEnabledRuntimes === null) {
        if (input.settingsVersion === settingsVersion) {
          const { newlyRetiredActive } = applyEnabledRuntimes(input.enabledRuntimes);
          if (catchingUp || newlyRetiredActive) index.stopParsing();
        }
      } else if (!matchesRuntimeSet(authoritativeEnabledRuntimes, input)) {
        // Admit an explicit read from shared settings only when no local settings update ran
        // after it began; delayed reads from an older local settings version are rejected.
        if (input.settingsVersion === settingsVersion) {
          const { newlyRetiredActive } = applyEnabledRuntimes(input.enabledRuntimes);
          if (catchingUp || newlyRetiredActive) index.stopParsing();
        } else {
          reply({ kind: "cancelled", requestId });
          settle();
          return;
        }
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

    setEnabledRuntimes: (runtimes: readonly RuntimeKind[]) => {
      const { changed, newlyRetiredActive } = applyEnabledRuntimes(runtimes);
      if (!changed) return;
      if (catchingUp || newlyRetiredActive) index.stopParsing();
      else settle();
    },
  };
};
