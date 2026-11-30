import { describe, expect, test } from "bun:test";
import { knownRuntimeKindValues, type RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { createUsagePricer } from "../../domain/usage/usage-pricing";
import type { UsageIndexFigures } from "../../domain/usage/usage-report";
import { HostOperationError } from "../../effect/host-errors";
import { createUsageIndexQueue } from "./usage-index-queue";
import type { UsageIndexReadInput, UsageIndexReply } from "./usage-worker-protocol";

const FIGURES: UsageIndexFigures = {
  resultAtMs: 0,
  range: { start: "2026-11-01", end: "2026-11-01" },
  granularity: "day",
  periodBounds: [],
  withoutHistory: [],
  issues: [],
  byRuntime: [],
  periods: [],
  byModel: [],
  byProject: [],
  projects: [],
  pricing: { source: "models.dev", updatedAtMs: null, failure: null },
};

const input = (
  runtimes: readonly RuntimeKind[],
  enabledRuntimes: readonly RuntimeKind[] = knownRuntimeKindValues,
): UsageIndexReadInput => ({
  timeZone: "UTC",
  runtimes,
  enabledRuntimes,
  range: { start: null, end: "2026-11-01" },
  workspaces: [],
  refresh: false,
  separateFolders: [],
  locations: {
    claude: "/c",
    codex: [],
    opencode: { directory: "/o", databaseFile: null },
    antigravity: "/a",
  },
});

const emptyPricing = () => ({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null });

type QueueOptions = Parameters<typeof createUsageIndexQueue>[0];

/** A queue over a fake index that logs its calls. A read of one runtime skips history. */
const harness = ({
  first = false,
  failRead = false,
  catchUpGate = Promise.resolve(),
  onCatchUp = () => {},
  indexOverrides,
  ratesCurrent,
}: {
  first?: boolean;
  failRead?: boolean;
  catchUpGate?: Promise<void>;
  onCatchUp?: () => void;
  indexOverrides?: Partial<QueueOptions["index"]>;
  ratesCurrent?: QueueOptions["rates"]["current"];
} = {}) => {
  const calls: string[] = [];
  const replies: UsageIndexReply[] = [];
  let onIdle = () => {};
  const idle = () => new Promise<void>((resolve) => (onIdle = resolve));
  const nameOf = (read: UsageIndexReadInput) => read.runtimes.join("+");
  const queue = createUsageIndexQueue({
    index: {
      isFirstRead: () => Effect.succeed(first),
      stopParsing: () => void calls.push("stop"),
      needsCatchUp: (read) => read.runtimes.length < read.enabledRuntimes.length,
      read: ({ input: read, first: isFirst, onProgress }) =>
        Effect.suspend(() => {
          calls.push(`read:${nameOf(read)}:${isFirst ? "first" : "later"}`);
          onProgress({
            phase: "reading",
            first: isFirst,
            summarized: 0,
            startedAt: "",
            runtimes: [],
          });
          return failRead
            ? Effect.fail(
                new HostOperationError({ operation: "usage.index.update", message: "Disk full." }),
              )
            : Effect.succeed({ kind: "figures" as const, figures: FIGURES });
        }),
      catchUp: ({ input: read }) =>
        Effect.sync(() => {
          calls.push(`catchUp:${nameOf(read)}`);
          onCatchUp();
        }).pipe(Effect.andThen(Effect.promise(() => catchUpGate))),
      ...indexOverrides,
    },
    rates: {
      current:
        ratesCurrent ??
        (() =>
          Effect.sync(() => {
            calls.push("rates");
            return emptyPricing();
          })),
    },
    reply: (message) => {
      replies.push(message);
      if (message.kind === "idle") onIdle();
    },
  });
  return { queue, calls, replies, idle, kinds: () => replies.map((reply) => reply.kind) };
};

describe("createUsageIndexQueue", () => {
  test("tells the clients about a first read before the rates and the read", async () => {
    const { queue, calls, replies, idle } = harness({ first: true });
    const done = idle();
    queue.read(1, input(knownRuntimeKindValues));
    await done;
    expect(calls).toEqual(["rates", "read:opencode+codex+claude+antigravity:first"]);
    expect(
      replies.map((reply) => (reply.kind === "progress" ? reply.progress.phase : reply.kind)),
    ).toEqual(["preparing", "reading", "result", "idle"]);
  });

  test("runs reads in arrival order and answers a canceled waiting read without a read", async () => {
    const { queue, calls, replies, idle } = harness();
    const done = idle();
    queue.read(1, input(knownRuntimeKindValues));
    queue.read(2, input(knownRuntimeKindValues));
    queue.cancel(2);
    await done;
    expect(calls).toEqual(["rates", "read:opencode+codex+claude+antigravity:later"]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "result", requestId: 1, result: FIGURES },
      { kind: "cancelled", requestId: 2 },
      { kind: "idle" },
    ]);
  });

  test("catches up skipped history after a read, and lets a new read go first", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let started = () => {};
    const catchingUp = new Promise<void>((resolve) => (started = resolve));
    const { queue, calls, idle, kinds } = harness({
      catchUpGate: gate,
      onCatchUp: () => started(),
    });
    const done = idle();
    queue.read(1, input(["codex"]));
    // The catch-up starts after the first read and waits at its gate.
    await catchingUp;
    queue.read(2, input(["claude"]));
    open();
    await done;
    expect(calls).toEqual([
      "rates",
      "read:codex:later",
      "rates",
      "catchUp:codex",
      "stop",
      "rates",
      "read:claude:later",
      "rates",
      "catchUp:claude",
    ]);
    expect(kinds().filter((kind) => kind === "idle")).toHaveLength(1);
  });

  test("drops a queued catch-up when a later read covers its enabled runtimes", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let started = () => {};
    const catchingUp = new Promise<void>((resolve) => (started = resolve));
    const { queue, calls, idle } = harness({
      catchUpGate: gate,
      onCatchUp: () => started(),
    });
    const done = idle();
    queue.read(1, input(["codex"], ["codex", "claude"]));
    await catchingUp;
    // Claude was disabled before the next read, so codex alone now covers enabledRuntimes.
    queue.setEnabledRuntimes(["codex"]);
    queue.read(2, input(["codex"], ["codex"]));
    open();
    await done;
    expect(calls).toEqual([
      "rates",
      "read:codex:later",
      "rates",
      "catchUp:codex",
      "stop",
      "stop",
      "rates",
      "read:codex:later",
    ]);
  });

  test("answers a failed read with the message of its failure", async () => {
    const { queue, replies, idle } = harness({ failRead: true });
    const done = idle();
    queue.read(1, input(knownRuntimeKindValues));
    await done;
    expect(replies.filter((reply) => reply.kind === "error")).toEqual([
      { kind: "error", requestId: 1, message: "Disk full." },
    ]);
  });

  test("stops a queued or pending catch-up before discovery when enabled runtimes become empty", async () => {
    const ratesGate = Promise.withResolvers<void>();
    const secondRatesStarted = Promise.withResolvers<void>();
    let rateCalls = 0;
    const events: string[] = [];
    const { queue, calls, idle } = harness({
      indexOverrides: {
        read: ({ input: read }) =>
          Effect.sync(() => {
            events.push(`read:${read.runtimes.join("+")}`);
            return { kind: "figures" as const, figures: FIGURES };
          }),
        catchUp: ({ input: read }) =>
          Effect.sync(() => {
            events.push(`catchUp:${read.enabledRuntimes.join("+")}`);
          }),
      },
      ratesCurrent: () =>
        Effect.suspend(() => {
          rateCalls += 1;
          if (rateCalls === 2) {
            secondRatesStarted.resolve();
            return Effect.promise(() => ratesGate.promise).pipe(Effect.as(emptyPricing()));
          }
          return Effect.succeed(emptyPricing());
        }),
    });
    const done = idle();
    queue.read(1, input(["claude"], ["claude", "opencode"]));
    await secondRatesStarted.promise;
    // Both runtimes are disabled while catch-up waits on rates, before discovery starts.
    queue.setEnabledRuntimes([]);
    ratesGate.resolve();
    await done;
    expect([...events, ...calls]).toEqual(["read:claude", "stop"]);
  });

  test("stops an in-flight catch-up when enabled runtimes shrink and restarts only for still-enabled runtimes", async () => {
    const gate = Promise.withResolvers<void>();
    const catchingUp = Promise.withResolvers<void>();
    const catchUpRuntimes: (readonly RuntimeKind[])[] = [];
    const stoppedBeforeChange: boolean[] = [];
    const stoppedAfterChange: boolean[] = [];
    const { queue, calls, idle } = harness({
      indexOverrides: {
        read: () => Effect.succeed({ kind: "figures" as const, figures: FIGURES }),
        catchUp: ({ input: read, isStopped }) =>
          Effect.suspend(() => {
            catchUpRuntimes.push([...read.enabledRuntimes]);
            if (catchUpRuntimes.length === 1) {
              stoppedBeforeChange.push(isStopped());
              catchingUp.resolve();
              return Effect.promise(() => gate.promise).pipe(
                Effect.tap(() => Effect.sync(() => stoppedAfterChange.push(isStopped()))),
              );
            }
            return Effect.void;
          }),
      },
      ratesCurrent: () => Effect.succeed(emptyPricing()),
    });
    const done = idle();
    queue.read(1, input(["claude"], ["claude", "codex", "opencode"]));
    await catchingUp.promise;
    // OpenCode is disabled while catch-up is running; codex remains enabled.
    queue.setEnabledRuntimes(["claude", "codex"]);
    gate.resolve();
    await done;
    expect(calls).toEqual(["stop"]);
    expect(stoppedBeforeChange).toEqual([false]);
    expect(stoppedAfterChange).toEqual([true]);
    expect(catchUpRuntimes).toEqual([
      ["claude", "codex", "opencode"],
      ["claude", "codex"],
    ]);
  });

  test("retires a first foreground read waiting on rates when enabled runtimes change", async () => {
    const ratesGate = Promise.withResolvers<void>();
    const ratesStarted = Promise.withResolvers<void>();
    const readCalls: string[] = [];
    const { queue, calls, replies, idle } = harness({
      first: true,
      indexOverrides: {
        needsCatchUp: () => false,
        read: () =>
          Effect.sync(() => {
            readCalls.push("read");
            return { kind: "figures" as const, figures: FIGURES };
          }),
        catchUp: () => Effect.void,
      },
      ratesCurrent: () =>
        Effect.suspend(() => {
          ratesStarted.resolve();
          return Effect.promise(() => ratesGate.promise).pipe(Effect.as(emptyPricing()));
        }),
    });

    const done = idle();
    queue.read(1, input(["claude", "opencode"], ["claude", "opencode"]));
    await ratesStarted.promise;
    queue.setEnabledRuntimes([]);
    ratesGate.resolve();
    await done;

    expect([...readCalls, ...calls]).toEqual(["stop"]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "retired", requestId: 1 },
      { kind: "idle" },
    ]);
  });

  test("retires active and queued reads when enabled runtimes change, and ignores an unchanged set", async () => {
    const readGate = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const readCalls: string[] = [];
    const { queue, calls, replies, idle } = harness({
      indexOverrides: {
        needsCatchUp: () => false,
        read: ({ input: read, isRetired, onProgress }) =>
          Effect.suspend(() => {
            readCalls.push(`read:${read.runtimes.join("+")}`);
            readStarted.resolve();
            return Effect.promise(() => readGate.promise).pipe(
              Effect.map(() => {
                onProgress({
                  phase: "summarizing",
                  first: false,
                  summarized: 1,
                  startedAt: "",
                  runtimes: [],
                });
                return isRetired?.()
                  ? { kind: "retired" as const }
                  : { kind: "figures" as const, figures: FIGURES };
              }),
            );
          }),
        catchUp: () => Effect.void,
      },
      ratesCurrent: () => Effect.succeed(emptyPricing()),
    });

    const done = idle();
    queue.read(1, input(["claude", "codex"], ["claude", "codex"]));
    queue.read(2, input(["claude"], ["claude", "codex"]));
    await readStarted.promise;
    // Saving unrelated settings notifies the same runtime set and must not disrupt the read.
    queue.setEnabledRuntimes(["codex", "claude"]);
    expect([...readCalls, ...calls]).toEqual(["read:claude+codex"]);

    queue.setEnabledRuntimes(["claude"]);
    expect([...readCalls, ...calls]).toEqual(["read:claude+codex", "stop"]);
    readGate.resolve();
    await done;

    expect([...readCalls, ...calls]).toEqual(["read:claude+codex", "stop"]);
    expect(replies).toEqual([
      { kind: "retired", requestId: 1 },
      { kind: "retired", requestId: 2 },
      { kind: "idle" },
    ]);
  });

  test("rejects delayed reads that disagree with authoritative settings without overwriting them", async () => {
    const { queue, calls, replies } = harness();
    queue.setEnabledRuntimes([]);
    queue.read(1, input(["opencode"], ["opencode"]));
    queue.read(2, input(["opencode"], ["opencode"]));
    await Promise.resolve();

    expect(calls).toEqual([]);
    expect(replies.filter((reply) => reply.kind !== "idle")).toEqual([
      { kind: "retired", requestId: 1 },
      { kind: "retired", requestId: 2 },
    ]);
  });

  test("keeps a read permanently retired when a disabled runtime is re-enabled before it finishes", async () => {
    const readGate = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const retiredAtFinish: boolean[] = [];
    let readCount = 0;
    const { queue, calls, replies, idle } = harness({
      indexOverrides: {
        needsCatchUp: () => false,
        read: ({ isRetired }) =>
          Effect.suspend(() => {
            readCount += 1;
            if (readCount === 1) {
              readStarted.resolve();
              return Effect.promise(() => readGate.promise).pipe(
                Effect.map(() => {
                  const retired = isRetired?.() ?? false;
                  retiredAtFinish.push(retired);
                  return retired
                    ? { kind: "retired" as const }
                    : { kind: "figures" as const, figures: FIGURES };
                }),
              );
            }
            return Effect.succeed({ kind: "figures" as const, figures: FIGURES });
          }),
        catchUp: () => Effect.void,
      },
      ratesCurrent: () => Effect.succeed(emptyPricing()),
    });

    const firstDone = idle();
    queue.read(1, input(["claude"], ["claude"]));
    await readStarted.promise;
    queue.setEnabledRuntimes([]);
    // Re-enable Claude before the stopped read finishes.
    queue.setEnabledRuntimes(["claude"]);
    readGate.resolve();
    await firstDone;

    expect(calls).toEqual(["stop"]);
    expect(retiredAtFinish).toEqual([true]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "retired", requestId: 1 },
      { kind: "idle" },
    ]);

    const secondDone = idle();
    queue.read(2, input(["claude"], ["claude"]));
    await secondDone;
    expect(replies.filter((reply) => reply.kind === "result")).toEqual([
      { kind: "result", requestId: 2, result: FIGURES },
    ]);
  });

  test("preserves recalculated catch-up when a queued or active read retires", async () => {
    const secondReadGate = Promise.withResolvers<void>();
    const secondReadStarted = Promise.withResolvers<void>();
    const catchUpRuntimes: (readonly RuntimeKind[])[] = [];
    let readCount = 0;
    const { queue, replies, idle } = harness({
      indexOverrides: {
        read: ({ isRetired }) =>
          Effect.suspend(() => {
            readCount += 1;
            if (readCount === 2) {
              secondReadStarted.resolve();
              return Effect.promise(() => secondReadGate.promise).pipe(
                Effect.map(() =>
                  isRetired?.()
                    ? { kind: "retired" as const }
                    : { kind: "figures" as const, figures: FIGURES },
                ),
              );
            }
            return Effect.succeed({ kind: "figures" as const, figures: FIGURES });
          }),
        catchUp: ({ input: read }) =>
          Effect.sync(() => {
            catchUpRuntimes.push([...read.enabledRuntimes]);
          }),
      },
      ratesCurrent: () => Effect.succeed(emptyPricing()),
    });

    const done = idle();
    queue.read(1, input(["claude"], ["claude", "codex", "opencode"]));
    queue.read(2, input(["claude"], ["claude", "codex", "opencode"]));
    await secondReadStarted.promise;
    queue.setEnabledRuntimes(["claude", "codex"]);
    secondReadGate.resolve();
    await done;

    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "result", requestId: 1, result: FIGURES },
      { kind: "retired", requestId: 2 },
      { kind: "idle" },
    ]);
    expect(catchUpRuntimes).toEqual([["claude", "codex"]]);
  });

  test("answers retired instead of error when a retired read fails while loading rates", async () => {
    const ratesGate = Promise.withResolvers<void>();
    const ratesStarted = Promise.withResolvers<void>();
    const { queue, replies, idle } = harness({
      ratesCurrent: () =>
        Effect.suspend(() => {
          ratesStarted.resolve();
          return Effect.promise(() => ratesGate.promise).pipe(
            Effect.andThen(
              Effect.fail(
                new HostOperationError({
                  operation: "usage.rates.read",
                  message: "Rate cache unreadable.",
                }),
              ),
            ),
          );
        }),
    });

    const done = idle();
    queue.read(1, input(["claude"], ["claude"]));
    await ratesStarted.promise;
    queue.setEnabledRuntimes([]);
    ratesGate.resolve();
    await done;

    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "retired", requestId: 1 },
      { kind: "idle" },
    ]);
  });

  test("schedules catch-up after an active partial read is canceled by its caller", async () => {
    const readGate = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const catchUpRuntimes: (readonly RuntimeKind[])[] = [];
    const { queue, replies, idle } = harness({
      indexOverrides: {
        read: () =>
          Effect.suspend(() => {
            readStarted.resolve();
            return Effect.promise(() => readGate.promise).pipe(
              Effect.as({ kind: "figures" as const, figures: FIGURES }),
            );
          }),
        catchUp: ({ input: read }) =>
          Effect.sync(() => {
            catchUpRuntimes.push([...read.enabledRuntimes]);
          }),
      },
      ratesCurrent: () => Effect.succeed(emptyPricing()),
    });

    const done = idle();
    queue.read(1, input(["claude"], ["claude", "codex"]));
    await readStarted.promise;
    queue.cancel(1);
    readGate.resolve();
    await done;

    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "idle" },
    ]);
    expect(catchUpRuntimes).toEqual([["claude", "codex"]]);
  });
});
