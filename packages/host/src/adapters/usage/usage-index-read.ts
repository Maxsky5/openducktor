import type { RuntimeKind, UsageIndexProgress } from "@openducktor/contracts";
import { Effect } from "effect";
import { createUsageCalendar, usageReportPeriods } from "../../domain/usage/usage-calendar";
import {
  createUsageProjectGrouping,
  type UsageProjectGroup,
} from "../../domain/usage/usage-projects";
import { type UsageIndexFigures, USAGE_RATES_SOURCE } from "../../domain/usage/usage-report";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import type { UsageIndexSnapshot } from "./usage-index-snapshot";
import type { UsageIndexStore, UsageIndexWriter } from "./usage-index-store";
import { createUsageProgressTracker } from "./usage-index-progress";
import { toPublicUsageSource } from "./usage-locations";
import type { UsageParsePool, UsageParserFault } from "./usage-parse-pool";
import type { UsagePricing } from "./usage-rate-catalog";
import { createUsageRepositoryResolver } from "./usage-repositories";
import { type Discovery, discoverUsageSources } from "./usage-source-discovery";
import { readCodexSessions } from "./usage-source-sessions";
import { planUsageSync } from "./usage-sync-plan";
import type { UsageIndexReadInput } from "./usage-worker-protocol";

/** The runtimes, optional source IDs, and range start that a source check covered. */
type CheckScope = {
  runtimes: readonly RuntimeKind[];
  sourceIds?: readonly string[];
  sinceMs: number | null;
};

type Synced = {
  discovery: Discovery;
  checkedAtMs: number;
  scope: CheckScope;
  /** True when a cancel stopped the parse before every source of the check was claimed. */
  stopped: boolean;
};

/** A read of a new selection uses the check of an earlier read of these last minutes. */
const CHECK_REUSE_MS = 5 * 60_000;

const scopeKeys = (scope: Pick<CheckScope, "runtimes" | "sourceIds">): readonly string[] =>
  scope.sourceIds ?? scope.runtimes;

/** True for a check of every target key from the first record. */
const coversTarget = (scope: CheckScope, targetKeys: readonly string[]): boolean => {
  const keys = scopeKeys(scope);
  return scope.sinceMs === null && targetKeys.every((key) => keys.includes(key));
};

/**
 * The last complete source check. A read of another range or runtime answers from the index
 * with it while it is recent, unless the user asks for a refresh: a check stats every source and
 * digests a changed OpenCode database, which takes from 0.1 s to about 1 s.
 */
export const createUsageCheckMemo = (now: () => number = Date.now) => {
  let last: Synced | null = null;
  // Keys (sourceIds or runtimes) whose full history (`sinceMs === null`) was checked without stopping.
  const completeKeys = new Set<string>();
  return {
    record: (synced: Synced) => {
      if (synced.stopped) return;
      last = synced;
      if (synced.scope.sinceMs === null) {
        for (const key of scopeKeys(synced.scope)) completeKeys.add(key);
      }
    },
    /** The last check when it is recent and covers the sources/runtimes and the range of a read. */
    reusable: (requested: CheckScope): Synced | null => {
      if (!last || now() - last.checkedAtMs >= CHECK_REUSE_MS) return null;
      const { scope } = last;
      const requestedKeys = scopeKeys(requested);
      const lastKeys = scopeKeys(scope);
      if (!requestedKeys.every((key) => lastKeys.includes(key))) return null;
      const coversRange =
        scope.sinceMs === null ||
        (requested.sinceMs !== null && requested.sinceMs >= scope.sinceMs) ||
        requestedKeys.every((key) => completeKeys.has(key));
      return coversRange ? last : null;
    },
    /**
     * True when a read of `scope` skipped history of `targetKeys` that the index does not hold
     * yet: sources before its range, or sources of other enabled runtimes/profiles.
     */
    needsCatchUp: (scope: CheckScope, targetKeys: readonly string[]): boolean =>
      !targetKeys.every((key) => completeKeys.has(key)) && !coversTarget(scope, targetKeys),
  };
};

export type UsageProgressListener = (progress: UsageIndexProgress) => void;

type UsageReadError = HostOperationErrorAggregate | UsageParserFault;

/**
 * Removes the sources that left the disk and commits the parse of each new or changed one. A read
 * that parses sources reports its progress to `onProgress`, and returns its progress tracker.
 */
const syncSources = ({
  writer,
  pool,
  input,
  sinceMs,
  first,
  isCancelled,
  isRetired = () => false,
  onProgress,
}: {
  writer: UsageIndexWriter;
  pool: UsageParsePool;
  input: UsageIndexReadInput;
  sinceMs: number | null;
  /** A first read of an empty index. */
  first: boolean;
  isCancelled: () => boolean;
  /** True when a runtime settings change replaced this read's enabled runtime set. */
  isRetired?: () => boolean;
  onProgress: UsageProgressListener | null;
}) =>
  Effect.gen(function* () {
    const checkedAtMs = Date.now();
    // The first read of an empty index reads all history of the enabled runtimes, as the page
    // tells the user. A range or runtime that the user picks during it then finds its history read,
    // and adds no work.
    const scope: CheckScope = first
      ? {
          runtimes: input.enabledRuntimes,
          sinceMs: null,
        }
      : {
          runtimes: input.runtimes,
          sinceMs,
        };
    if (first && input.enabledSourceIds) {
      scope.sourceIds = input.enabledSourceIds;
    } else if (!first && input.sourceIds) {
      scope.sourceIds = input.sourceIds;
    }
    // A caller cancel lets a first read finish indexing for the next selection, but a runtime
    // settings change always stops discovery and new parse claims.
    const stopsEarly = () => isRetired() || (!first && isCancelled());
    if (scope.runtimes.length === 0 || stopsEarly()) {
      const discovery: Discovery = {
        sources: [],
        withoutHistory: [],
        withoutHistorySources: [],
        unreadableRuntimes: [],
        unreadableSources: [],
        unreadablePaths: [],
      };
      return {
        synced: { discovery, checkedAtMs, scope, stopped: stopsEarly() },
        progress: null,
      };
    }
    const selectedSources = scope.sourceIds
      ? input.enabledSources.filter((s) => scope.sourceIds!.includes(s.id))
      : input.enabledSources.filter((s) => scope.runtimes.includes(s.runtimeKind));
    const discovery = discoverUsageSources(selectedSources);
    const syncPlanInput: Parameters<typeof planUsageSync>[0] = {
      runtimes: scope.runtimes,
      onDisk: discovery.sources,
      unreadablePaths: discovery.unreadablePaths,
      stored: yield* writer.sources(),
      sinceMs: scope.sinceMs,
    };
    if (scope.sourceIds) {
      syncPlanInput.sourceIds = scope.sourceIds;
    }
    const plan = planUsageSync(syncPlanInput);
    if (stopsEarly()) {
      return {
        synced: { discovery, checkedAtMs, scope, stopped: true },
        progress: null,
      };
    }
    for (const sourceId of plan.removeIds) yield* writer.removeSource(sourceId);
    const availableSources = input.enabledSources.map(toPublicUsageSource);
    const progress =
      onProgress && plan.jobs.length > 0
        ? createUsageProgressTracker(
            plan.jobs,
            first,
            (event) => {
              if (!isRetired()) onProgress(event);
            },
            Date.now,
            availableSources,
          )
        : null;
    const parse = pool.run({
      jobs: plan.jobs,
      commit: (jobIndex, job, result) =>
        writer
          .applySource({
            runtime: job.runtime,
            usageSourceId: job.usageSourceId,
            path: job.path,
            fingerprint: job.fingerprint,
            resume: result.resume,
            parserState: result.parserState,
            issue: result.issue,
            mode: result.mode,
            units: result.units,
          })
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (!isRetired()) progress?.finished(jobIndex);
              }),
            ),
          ),
      isCancelled: stopsEarly,
      onProgress: (jobIndex, inside) => {
        if (!isRetired()) progress?.inside(jobIndex, inside);
      },
    });
    // The root sessions of Codex rollouts come from their first lines, read beside the parse.
    if (progress)
      yield* Effect.all([parse, readCodexSessions(plan.jobs, progress.sessionOf, stopsEarly)], {
        concurrency: "unbounded",
        discard: true,
      });
    else yield* parse;
    if (isRetired()) progress?.stop();
    else progress?.summarizing();
    const synced: Synced = {
      discovery,
      checkedAtMs,
      scope,
      stopped: stopsEarly(),
    };
    return { synced, progress };
  });

/** The figures of the range, the issues, and the project groups of the recorded folders. */
const reportOf = ({
  repositories,
  snapshot,
  input,
  pricing,
  synced: { discovery, checkedAtMs },
}: {
  repositories: ReturnType<typeof createUsageRepositoryResolver>;
  snapshot: UsageIndexSnapshot;
  input: UsageIndexReadInput;
  pricing: UsagePricing;
  synced: Synced;
}): Effect.Effect<UsageIndexFigures, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const { range, granularity, periods } = usageReportPeriods(
      input.range,
      yield* snapshot.earliestDates(input.sourceIds),
      input.runtimes,
    );
    const scope: Parameters<UsageIndexSnapshot["projectFolders"]>[0] = {
      ...range,
      runtimes: input.runtimes,
    };
    if (input.sourceIds) {
      scope.usageSourceIds = input.sourceIds;
    }
    // Git names the repository of each recorded folder, between the queries of the snapshot.
    const folders = yield* snapshot.projectFolders(scope);
    const grouping = createUsageProjectGrouping(
      input.workspaces,
      input.separateFolders,
      repositories(
        folders.flatMap(({ folder }) => (folder === null ? [] : [folder])),
        input.workspaces.map((workspace) => workspace.repoPath),
      ),
    );
    const groups = new Map<string, UsageProjectGroup>();
    const projectGroups = folders.map(({ projectId, folder }) => {
      const group = grouping(folder);
      groups.set(group.key, group);
      return { projectId, group: group.key };
    });
    const aggregate = yield* snapshot.aggregate({ ...scope, periods, projectGroups });
    const locationIssues =
      discovery.unreadableSources.length > 0
        ? discovery.unreadableSources.map(({ id, runtime }) => ({
            runtime,
            usageSourceId: id,
            scope: "location" as const,
            code: "unreadable" as const,
            firstAtMs: null,
            lastAtMs: null,
          }))
        : discovery.unreadableRuntimes.map((runtime) => ({
            runtime,
            scope: "location" as const,
            code: "unreadable" as const,
            firstAtMs: null,
            lastAtMs: null,
          }));
    return {
      ...aggregate,
      range,
      granularity,
      periodBounds: periods,
      issues: [...locationIssues, ...(yield* snapshot.issues())],
      resultAtMs: checkedAtMs,
      withoutHistory: discovery.withoutHistory,
      withoutHistorySources: discovery.withoutHistorySources,
      projects: [...groups.values()],
      pricing: {
        source: USAGE_RATES_SOURCE,
        updatedAtMs: pricing.updatedAtMs,
        failure: pricing.failure,
      },
    };
  });

/**
 * Reads the usage index for the index worker. It keeps the parse pool, the git data of the
 * recorded folders, and the last source check between reads.
 */
export type UsageIndexReadResult =
  | { kind: "figures"; figures: UsageIndexFigures }
  | { kind: "retired" };

export const createUsageIndexReader = ({
  store,
  pool,
}: {
  store: UsageIndexStore;
  pool: UsageParsePool;
}) => {
  /** Resolves recorded folders to repositories, and keeps what it learned from the disk. */
  const repositories = createUsageRepositoryResolver();
  const checks = createUsageCheckMemo();
  const sinceOf = (input: UsageIndexReadInput): number | null =>
    input.range.start === null
      ? null
      : createUsageCalendar(input.timeZone).startOf(input.range.start);

  return {
    /** True when the index holds no source yet, so the next read is a first read. */
    isFirstRead: (): Effect.Effect<boolean, HostOperationErrorAggregate> => store.isEmpty(),

    /** Stops the parse of the active read from claiming more jobs when it is canceled. */
    stopParsing: () => pool.stop(),

    /** True when a read of `input` skipped history of enabled runtimes/sources that a catch-up must parse. */
    needsCatchUp: (input: UsageIndexReadInput): boolean => {
      const checkScope: CheckScope = {
        runtimes: input.runtimes,
        sinceMs: sinceOf(input),
      };
      if (input.sourceIds) {
        checkScope.sourceIds = input.sourceIds;
      }
      return checks.needsCatchUp(checkScope, input.enabledSourceIds ?? input.enabledRuntimes);
    },

    /**
     * Checks the sources of the range and its runtimes, rolls them up, and reads the report
     * figures in one write transaction of the index. A read of a new selection can use a recent
     * check of an earlier read instead. A canceled read stops new parses, and still commits the
     * sources that its parsers finished, with their rollup.
     */
    read: ({
      input,
      pricing,
      first,
      isCancelled,
      isRetired = () => false,
      onProgress,
    }: {
      input: UsageIndexReadInput;
      pricing: UsagePricing;
      /** A first read of an empty index, from `isFirstRead`. */
      first: boolean;
      isCancelled: () => boolean;
      /** True when a runtime settings change replaced this read's enabled runtime set. */
      isRetired?: () => boolean;
      onProgress: UsageProgressListener;
    }): Effect.Effect<UsageIndexReadResult, UsageReadError> => {
      if (isRetired()) return Effect.succeed({ kind: "retired" });
      const sinceMs = sinceOf(input);
      let reused: Synced | null = null;
      if (!input.refresh) {
        const reusableScope: CheckScope = {
          runtimes: input.runtimes,
          sinceMs,
        };
        if (input.sourceIds) {
          reusableScope.sourceIds = input.sourceIds;
        }
        reused = checks.reusable(reusableScope);
      }
      let progress: ReturnType<typeof createUsageProgressTracker> | null = null;
      let checked: Synced | null = null;
      return store
        .read({
          calendar: createUsageCalendar(input.timeZone),
          pricer: pricing.pricer,
          sync: (writer) =>
            reused
              ? Effect.succeed(reused)
              : syncSources({
                  writer,
                  pool,
                  input,
                  sinceMs,
                  first,
                  isCancelled,
                  isRetired,
                  onProgress,
                }).pipe(
                  Effect.map((result) => {
                    progress = result.progress;
                    checked = result.synced;
                    return result.synced;
                  }),
                ),
          report: (snapshot, synced): Effect.Effect<UsageIndexReadResult, UsageReadError> =>
            isRetired()
              ? Effect.succeed({ kind: "retired" })
              : reportOf({ repositories, snapshot, input, pricing, synced }).pipe(
                  Effect.map((figures) => ({ kind: "figures", figures })),
                ),
          onRollup: (fraction) => {
            if (isRetired()) progress?.stop();
            else progress?.rollup(fraction);
          },
          // A check counts only once its sources commit: a failed transaction rolls them back.
        })
        .pipe(
          Effect.ensuring(Effect.sync(() => progress?.stop())),
          Effect.tap(() =>
            Effect.sync(() => {
              if (checked) checks.record(checked);
            }),
          ),
        );
    },

    /**
     * Parses the history that a read skipped: sources before its range and sources of other
     * enabled runtimes. A later read of another range or runtime then finds its history parsed. It
     * stops claiming parse jobs as soon as `isStopped` returns true; jobs in progress still commit.
     */
    catchUp: ({
      input,
      pricing,
      isStopped,
    }: {
      input: UsageIndexReadInput;
      pricing: UsagePricing;
      isStopped: () => boolean;
    }): Effect.Effect<void, UsageReadError> => {
      let checked: Synced | null = null;
      return store
        .read({
          calendar: createUsageCalendar(input.timeZone),
          pricer: pricing.pricer,
          sync: (writer) => {
            const catchUpInput: UsageIndexReadInput = {
              ...input,
              runtimes: input.enabledRuntimes,
            };
            if (input.enabledSourceIds) {
              catchUpInput.sourceIds = input.enabledSourceIds;
            }
            return syncSources({
              writer,
              pool,
              input: catchUpInput,
              sinceMs: null,
              first: false,
              isCancelled: isStopped,
              onProgress: null,
            }).pipe(Effect.map(({ synced }) => (checked = synced)));
          },
          report: () => Effect.void,
        })
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (checked) checks.record(checked);
            }),
          ),
        );
    },
  };
};

export type UsageIndexReader = ReturnType<typeof createUsageIndexReader>;
