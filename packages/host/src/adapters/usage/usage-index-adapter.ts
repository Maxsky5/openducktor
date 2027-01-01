import { availableParallelism } from "node:os";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { siblingWorkerUrl } from "../../infrastructure/sibling-worker-url";
import type {
  RuntimeKind,
  RuntimeProfileSettings,
  UsageIndexProgress,
} from "@openducktor/contracts";
import type { UsageIndexFigures } from "../../domain/usage/usage-report";
import type {
  UsageIndexPort,
  UsageReadInput,
  UsageSourceLocation,
} from "../../ports/usage-index-port";
import { USAGE_RATES_URL } from "./usage-rate-catalog";
import {
  createUsageRuntimeSettingsGate,
  sameNullableStringSet,
  sameRuntimeSet,
} from "./usage-runtime-settings";
import type { UsageIndexReply, UsageIndexRequest } from "./usage-worker-protocol";

const indexWorkerUrl = siblingWorkerUrl(import.meta.url, "usage-index-worker");
const parserWorkerUrl = siblingWorkerUrl(import.meta.url, "usage-parser-worker");

/** Up to 4 parsers, and at most half of the cores, so running sessions keep the rest. */
const PARSER_COUNT = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

/**
 * The threads stop together after this time without a request. A user who looks at the page and
 * then picks another range or runtime finds them, and their caches, still running.
 */
const IDLE_MS = 5 * 60_000;

/**
 * The space for short-lived objects of each thread. By default it grows with the memory of the
 * computer, and the threads of a first read then hold about 1 GB more at the same speed. Objects
 * that outlive it move to the normal heap, so this limit cannot run out.
 */
const THREAD_LIMITS = { maxYoungGenerationSizeMb: 32 };

type Threads = { index: Worker; parsers: Worker[] };
type Pending = {
  resolve: (result: UsageIndexFigures) => void;
  reject: (error: HostOperationError) => void;
};

const threadFailure = (cause: unknown) =>
  new HostOperationError({
    operation: "usage.index.worker",
    message: "The usage reader stopped. Select Retry.",
    cause,
  });

const runtimesChangedFailure = () =>
  new HostOperationError({
    operation: "usage.index.read",
    message: "Enabled runtimes changed during the usage read. Select Retry.",
  });

/**
 * Runs the usage index on worker threads. The threads start with the first read and stop
 * together 5 minutes after the worker reports that it is idle.
 */
export const createUsageIndexAdapter = ({
  indexPath,
  resolveSources,
  onProgress,
  ratesUrl = USAGE_RATES_URL,
}: {
  indexPath: string;
  /** Resolves distinct usage sources asynchronously across enabled and configured profiles. */
  resolveSources: (
    profiles: readonly RuntimeProfileSettings[],
  ) => Effect.Effect<readonly UsageSourceLocation[]>;
  /** Gets the parse progress of each read that reads new history. */
  onProgress: (progress: UsageIndexProgress) => void;
  /** The rate catalog to download. Tests serve their own. */
  ratesUrl?: string;
}): UsageIndexPort => {
  let threads: Threads | null = null;
  let nextRequestId = 1;
  const runtimeSettings = createUsageRuntimeSettingsGate();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<number, Pending>();
  /**
   * Reads whose progress the clients get, keyed by request ID to their enabled runtimes. A
   * canceled read stays here until the worker ends it; a runtime-settings change prunes reads from
   * the previous runtime set immediately so trailing queued messages never leak to clients.
   */
  const reporting = new Map<
    number,
    { runtimes: readonly RuntimeKind[]; sourceIds: readonly string[] | null }
  >();

  const stop = () => {
    const current = threads;
    threads = null;
    // A stopped worker answers nothing, so the reads in flight fail now.
    const stopped = threadFailure(new Error("The usage reader stopped."));
    for (const request of pending.values()) request.reject(stopped);
    pending.clear();
    reporting.clear();
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (!current) return Promise.resolve();
    return Promise.allSettled([
      current.index.terminate(),
      ...current.parsers.map((parser) => parser.terminate()),
    ]).then(() => undefined);
  };

  const failAll = (cause: unknown) => {
    const error = threadFailure(cause);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    reporting.clear();
    void stop();
  };

  const start = (): Threads => {
    const parsers: Worker[] = [];
    const ports: MessagePort[] = [];
    for (let index = 0; index < PARSER_COUNT; index++) {
      const parser = new Worker(parserWorkerUrl, {
        name: "openducktor-usage-parser",
        resourceLimits: THREAD_LIMITS,
      });
      const channel = new MessageChannel();
      parser.postMessage({ indexPort: channel.port2 }, [channel.port2]);
      parser.on("error", failAll);
      parsers.push(parser);
      ports.push(channel.port1);
    }
    const index = new Worker(indexWorkerUrl, {
      name: "openducktor-usage-index",
      resourceLimits: THREAD_LIMITS,
    });
    index.postMessage(
      {
        kind: "init",
        indexPath,
        ratesUrl,
        parserPorts: ports,
        enabledRuntimes: runtimeSettings.enabledRuntimes(),
        enabledSourceIds: runtimeSettings.enabledSourceIds(),
      } satisfies UsageIndexRequest,
      ports,
    );
    index.on("error", failAll);
    index.on("exit", (code) => {
      if (threads?.index === index) failAll(new Error(`The usage index exited with code ${code}.`));
    });
    index.on("message", (reply: UsageIndexReply) => {
      // The worker says when its queue and its background catch-up are done.
      if (reply.kind === "idle") {
        if (pending.size === 0 && !idleTimer) {
          idleTimer = setTimeout(() => void stop(), IDLE_MS);
          idleTimer.unref?.();
        }
        return;
      }
      const request = pending.get(reply.requestId);
      if (reply.kind === "progress") {
        if (reporting.has(reply.requestId)) onProgress(reply.progress);
        return;
      }
      reporting.delete(reply.requestId);
      pending.delete(reply.requestId);
      if (reply.kind === "result") request?.resolve(reply.result);
      else if (reply.kind === "error")
        request?.reject(
          new HostOperationError({ operation: "usage.index.read", message: reply.message }),
        );
      else if (reply.kind === "retired") request?.reject(runtimesChangedFailure());
    });
    return { index, parsers };
  };

  const postEnabledRuntimes = (
    update: { runtimes: readonly RuntimeKind[]; sourceIds: readonly string[] | null } | null,
  ) => {
    if (!update) return;
    const { runtimes, sourceIds } = update;
    for (const [requestId, readState] of reporting) {
      if (
        !sameRuntimeSet(readState.runtimes, runtimes) ||
        !sameNullableStringSet(readState.sourceIds, sourceIds)
      ) {
        reporting.delete(requestId);
        const request = pending.get(requestId);
        if (request) {
          pending.delete(requestId);
          request.reject(runtimesChangedFailure());
        }
      }
    }
    if (!threads) return;
    const message: Extract<UsageIndexRequest, { kind: "set_enabled_runtimes" }> = {
      kind: "set_enabled_runtimes",
      runtimes,
    };
    if (sourceIds) message.sourceIds = sourceIds;
    threads.index.postMessage(message);
  };

  const readAtVersion = (
    observedVersion: number,
    input: UsageReadInput,
  ): Effect.Effect<UsageIndexFigures, HostOperationError> =>
    Effect.callback<UsageIndexFigures, HostOperationError>((resume) => {
      const admission = runtimeSettings.admitRead(observedVersion, input);
      if (admission.kind === "rejected") {
        resume(Effect.fail(runtimesChangedFailure()));
        return;
      }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      const hadThreads = threads !== null;
      let current: Threads;
      try {
        threads ??= start();
        current = threads;
      } catch (cause) {
        resume(Effect.fail(threadFailure(cause)));
        return;
      }
      if (hadThreads && admission.updatedRuntimes) {
        postEnabledRuntimes({
          runtimes: admission.updatedRuntimes,
          sourceIds: admission.updatedSourceIds,
        });
      }
      const requestId = nextRequestId++;
      reporting.set(requestId, {
        runtimes: input.enabledRuntimes,
        sourceIds: input.enabledSourceIds,
      });
      pending.set(requestId, {
        resolve: (result) => resume(Effect.succeed(result)),
        reject: (error) => resume(Effect.fail(error)),
      });
      current.index.postMessage({
        kind: "read",
        requestId,
        input,
      } satisfies UsageIndexRequest);
      // A canceled request stops dispatching new sources. Sources in progress still commit.
      return Effect.sync(() => {
        if (!pending.delete(requestId)) return;
        current.index.postMessage({ kind: "cancel", requestId } satisfies UsageIndexRequest);
      });
    });

  return {
    beginReadScope: () => {
      const observedVersion = runtimeSettings.snapshotVersion();
      return {
        syncEnabledRuntimes: (runtimes, sourceIds) =>
          Effect.sync(() => {
            postEnabledRuntimes(runtimeSettings.syncObserved(observedVersion, runtimes, sourceIds));
          }),
        read: (input) => readAtVersion(observedVersion, input),
      };
    },
    resolveSources,
    setEnabledRuntimes: (runtimes, sourceIds) =>
      Effect.sync(() => {
        postEnabledRuntimes(runtimeSettings.applyLocalUpdate(runtimes, sourceIds));
      }),
    shutdown: () => Effect.promise(stop),
  };
};
