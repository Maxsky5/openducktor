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

/** A queue over a fake index that logs its calls. A read of one runtime skips history. */
const harness = ({
  first = false,
  failRead = false,
  catchUpGate = Promise.resolve(),
  onCatchUp = () => {},
}: {
  first?: boolean;
  failRead?: boolean;
  catchUpGate?: Promise<void>;
  onCatchUp?: () => void;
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
            : Effect.succeed(FIGURES);
        }),
      catchUp: ({ input: read }) =>
        Effect.sync(() => {
          calls.push(`catchUp:${nameOf(read)}`);
          onCatchUp();
        }).pipe(Effect.andThen(Effect.promise(() => catchUpGate))),
    },
    rates: {
      current: () =>
        Effect.sync(() => {
          calls.push("rates");
          return { pricer: createUsagePricer({}), updatedAtMs: null, failure: null };
        }),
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
    queue.read(2, input(["codex"], ["codex"]));
    open();
    await done;
    expect(calls).toEqual([
      "rates",
      "read:codex:later",
      "rates",
      "catchUp:codex",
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
    let openRates = () => {};
    let rateCalls = 0;
    const ratesGate = new Promise<void>((resolve) => (openRates = resolve));
    let onSecondRates = () => {};
    const secondRatesStarted = new Promise<void>((resolve) => (onSecondRates = resolve));
    const calls: string[] = [];
    let onIdle = () => {};
    const idle = () => new Promise<void>((resolve) => (onIdle = resolve));
    const queue = createUsageIndexQueue({
      index: {
        isFirstRead: () => Effect.succeed(false),
        stopParsing: () => void calls.push("stop"),
        needsCatchUp: (read) => read.runtimes.length < read.enabledRuntimes.length,
        read: ({ input: read }) =>
          Effect.sync(() => {
            calls.push(`read:${read.runtimes.join("+")}`);
            return FIGURES;
          }),
        catchUp: ({ input: read }) =>
          Effect.sync(() => {
            calls.push(`catchUp:${read.enabledRuntimes.join("+")}`);
          }),
      },
      rates: {
        current: () =>
          Effect.suspend(() => {
            rateCalls += 1;
            if (rateCalls === 2) {
              onSecondRates();
              return Effect.promise(() => ratesGate).pipe(
                Effect.as({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null }),
              );
            }
            return Effect.succeed({
              pricer: createUsagePricer({}),
              updatedAtMs: null,
              failure: null,
            });
          }),
      },
      reply: (message) => {
        if (message.kind === "idle") onIdle();
      },
    });
    const done = idle();
    queue.read(1, input(["claude"], ["claude", "opencode"]));
    await secondRatesStarted;
    // Both runtimes are disabled while catch-up waits on rates, before discovery starts.
    queue.setEnabledRuntimes([]);
    openRates();
    await done;
    expect(calls).toEqual(["read:claude", "stop"]);
  });

  test("stops an in-flight catch-up when enabled runtimes shrink and restarts only for still-enabled runtimes", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let started = () => {};
    const catchingUp = new Promise<void>((resolve) => (started = resolve));
    const catchUpRuntimes: (readonly RuntimeKind[])[] = [];
    let onIdle = () => {};
    const idle = () => new Promise<void>((resolve) => (onIdle = resolve));
    let stops = 0;
    const queue = createUsageIndexQueue({
      index: {
        isFirstRead: () => Effect.succeed(false),
        stopParsing: () => {
          stops += 1;
        },
        needsCatchUp: (read) => read.runtimes.length < read.enabledRuntimes.length,
        read: () => Effect.succeed(FIGURES),
        catchUp: ({ input: read }) =>
          Effect.suspend(() => {
            catchUpRuntimes.push([...read.enabledRuntimes]);
            if (catchUpRuntimes.length === 1) {
              started();
              return Effect.promise(() => gate);
            }
            return Effect.void;
          }),
      },
      rates: {
        current: () =>
          Effect.succeed({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null }),
      },
      reply: (message) => {
        if (message.kind === "idle") onIdle();
      },
    });
    const done = idle();
    queue.read(1, input(["claude"], ["claude", "codex", "opencode"]));
    await catchingUp;
    // OpenCode is disabled while catch-up is running; codex remains enabled.
    queue.setEnabledRuntimes(["claude", "codex"]);
    open();
    await done;
    expect(stops).toBe(1);
    expect(catchUpRuntimes).toEqual([
      ["claude", "codex", "opencode"],
      ["claude", "codex"],
    ]);
  });

  test("retires a first foreground read waiting on rates when enabled runtimes change", async () => {
    let openRates = () => {};
    const ratesGate = new Promise<void>((resolve) => (openRates = resolve));
    let onRates = () => {};
    const ratesStarted = new Promise<void>((resolve) => (onRates = resolve));
    const calls: string[] = [];
    const replies: UsageIndexReply[] = [];
    let onIdle = () => {};
    const idle = new Promise<void>((resolve) => (onIdle = resolve));
    const queue = createUsageIndexQueue({
      index: {
        isFirstRead: () => Effect.succeed(true),
        stopParsing: () => void calls.push("stop"),
        needsCatchUp: () => false,
        read: () =>
          Effect.sync(() => {
            calls.push("read");
            return FIGURES;
          }),
        catchUp: () => Effect.void,
      },
      rates: {
        current: () =>
          Effect.suspend(() => {
            onRates();
            return Effect.promise(() => ratesGate).pipe(
              Effect.as({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null }),
            );
          }),
      },
      reply: (message) => {
        replies.push(message);
        if (message.kind === "idle") onIdle();
      },
    });

    queue.read(1, input(["claude", "opencode"], ["claude", "opencode"]));
    await ratesStarted;
    queue.setEnabledRuntimes([]);
    openRates();
    await idle;

    expect(calls).toEqual(["stop"]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "idle" },
    ]);
  });

  test("retires active and queued reads when enabled runtimes change, and ignores an unchanged set", async () => {
    let openRead = () => {};
    const readGate = new Promise<void>((resolve) => (openRead = resolve));
    let onRead = () => {};
    const readStarted = new Promise<void>((resolve) => (onRead = resolve));
    const calls: string[] = [];
    const replies: UsageIndexReply[] = [];
    let onIdle = () => {};
    const idle = new Promise<void>((resolve) => (onIdle = resolve));
    const queue = createUsageIndexQueue({
      index: {
        isFirstRead: () => Effect.succeed(false),
        stopParsing: () => void calls.push("stop"),
        needsCatchUp: () => false,
        read: ({ input: read, isRetired }) =>
          Effect.suspend(() => {
            calls.push(`read:${read.runtimes.join("+")}`);
            onRead();
            return Effect.promise(() => readGate).pipe(
              Effect.map(() => (isRetired?.() ? null : FIGURES)),
            );
          }),
        catchUp: () => Effect.void,
      },
      rates: {
        current: () =>
          Effect.succeed({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null }),
      },
      reply: (message) => {
        replies.push(message);
        if (message.kind === "idle") onIdle();
      },
    });

    queue.read(1, input(["claude", "codex"], ["claude", "codex"]));
    queue.read(2, input(["claude"], ["claude", "codex"]));
    await readStarted;
    // Saving unrelated settings notifies the same runtime set and must not disrupt the read.
    queue.setEnabledRuntimes(["codex", "claude"]);
    expect(calls).toEqual(["read:claude+codex"]);

    queue.setEnabledRuntimes(["claude"]);
    expect(calls).toEqual(["read:claude+codex", "stop"]);
    openRead();
    await idle;

    expect(calls).toEqual(["read:claude+codex", "stop"]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "cancelled", requestId: 2 },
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
      { kind: "cancelled", requestId: 1 },
      { kind: "cancelled", requestId: 2 },
    ]);
  });

  test("admits an explicit read with the latest local settingsVersion after external settings changes", async () => {
    const { queue, calls, replies, idle } = harness();
    queue.setEnabledRuntimes(["claude", "codex"]);
    const versionAfterSave = queue.settingsVersion();

    // A delayed read carrying an older version is rejected.
    queue.read(1, { ...input(["claude"], ["claude"]), settingsVersion: versionAfterSave - 1 });
    expect(replies.filter((reply) => reply.kind === "cancelled")).toEqual([
      { kind: "cancelled", requestId: 1 },
    ]);

    // A fresh explicit read carrying the latest local version updates the worker and succeeds.
    const done = idle();
    queue.read(2, { ...input(["claude"], ["claude"]), settingsVersion: versionAfterSave });
    await done;
    expect(calls).toEqual(["rates", "read:claude:later"]);
    expect(replies.filter((reply) => reply.kind === "result")).toEqual([
      { kind: "result", requestId: 2, result: FIGURES },
    ]);

    // A delayed read from before the external-settings promotion is rejected.
    queue.read(3, {
      ...input(["claude", "codex"], ["claude", "codex"]),
      settingsVersion: versionAfterSave,
    });
    expect(replies.filter((reply) => reply.kind === "cancelled")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "cancelled", requestId: 3 },
    ]);
  });

  test("keeps a read permanently retired when a disabled runtime is re-enabled before it finishes", async () => {
    let openRead = () => {};
    const readGate = new Promise<void>((resolve) => (openRead = resolve));
    let onRead = () => {};
    const readStarted = new Promise<void>((resolve) => (onRead = resolve));
    const retiredAtFinish: boolean[] = [];
    const calls: string[] = [];
    const replies: UsageIndexReply[] = [];
    let onIdle = () => {};
    const idle = () => new Promise<void>((resolve) => (onIdle = resolve));
    let readCount = 0;
    const queue = createUsageIndexQueue({
      index: {
        isFirstRead: () => Effect.succeed(false),
        stopParsing: () => void calls.push("stop"),
        needsCatchUp: () => false,
        read: ({ isRetired }) =>
          Effect.suspend(() => {
            readCount += 1;
            if (readCount === 1) {
              onRead();
              return Effect.promise(() => readGate).pipe(
                Effect.map(() => {
                  const retired = isRetired?.() ?? false;
                  retiredAtFinish.push(retired);
                  return retired ? null : FIGURES;
                }),
              );
            }
            return Effect.succeed(FIGURES);
          }),
        catchUp: () => Effect.void,
      },
      rates: {
        current: () =>
          Effect.succeed({ pricer: createUsagePricer({}), updatedAtMs: null, failure: null }),
      },
      reply: (message) => {
        replies.push(message);
        if (message.kind === "idle") onIdle();
      },
    });

    const firstDone = idle();
    queue.read(1, { ...input(["claude"], ["claude"]), settingsVersion: queue.settingsVersion() });
    await readStarted;
    queue.setEnabledRuntimes([]);
    // Re-enable Claude before the stopped read finishes.
    queue.setEnabledRuntimes(["claude"]);
    openRead();
    await firstDone;

    expect(calls).toEqual(["stop"]);
    expect(retiredAtFinish).toEqual([true]);
    expect(replies.filter((reply) => reply.kind !== "progress")).toEqual([
      { kind: "cancelled", requestId: 1 },
      { kind: "idle" },
    ]);

    const secondDone = idle();
    queue.read(2, { ...input(["claude"], ["claude"]), settingsVersion: queue.settingsVersion() });
    await secondDone;
    expect(replies.filter((reply) => reply.kind === "result")).toEqual([
      { kind: "result", requestId: 2, result: FIGURES },
    ]);
  });
});
