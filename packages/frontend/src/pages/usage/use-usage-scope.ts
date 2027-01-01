import {
  type AgentRuntimes,
  type UsageSource,
  type RuntimeProfileSettings,
  type RunnersListResult,
  type RuntimeKind,
  joinUsageId,
  isRuntimeConfiguredAndEnabled,
  isRuntimeProfileConfiguredAndEnabled,
} from "@openducktor/contracts";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { usageSourcesQueryOptions } from "@openducktor/frontend-core/queries/usage";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { USAGE_RUNTIMES } from "./usage-format";

const enabledUsageRuntimes = (
  agentRuntimes: AgentRuntimes,
  runtimeProfiles?: readonly RuntimeProfileSettings[] | undefined,
): RuntimeKind[] => {
  if (runtimeProfiles && runtimeProfiles.length > 0) {
    const enabledKinds = new Set(
      runtimeProfiles
        .filter((profile) => isRuntimeProfileConfiguredAndEnabled(profile))
        .map((profile) => profile.runtimeKind),
    );
    return USAGE_RUNTIMES.filter((candidate) => enabledKinds.has(candidate));
  }
  return USAGE_RUNTIMES.filter((candidate) =>
    isRuntimeConfiguredAndEnabled(agentRuntimes, candidate),
  );
};

const usageSourcesScopeKey = (usageSources: readonly UsageSource[] | undefined): string => {
  if (!usageSources || usageSources.length === 0) return "";
  return usageSources
    .map((source) => `${source.runtimeKind}:${source.id}:${source.runtimeProfileNames.join(",")}`)
    .toSorted()
    .join("|");
};

const registeredOf = (registry: RunnersListResult | undefined) =>
  registry?.runners.filter((row) => row.status !== "revoked") ?? [];

function reportScope(
  hostInstanceId: string | undefined,
  registered: ReturnType<typeof registeredOf>,
  inventory: readonly (readonly UsageSource[])[] | undefined,
  configured?: RuntimeKind[],
) {
  const online = registered.filter((row) => row.status === "online");
  const sources = inventory?.flatMap((items, index) => {
    const runner = online[index]!;
    return items.map((source) => ({ ...source, id: joinUsageId(runner.runnerId, source.id) }));
  });
  const kinds = new Set(sources?.map((row) => row.runtimeKind));
  return {
    /** The registered runners. */
    registered,
    runtimes: configured ?? USAGE_RUNTIMES.filter((kind) => kinds.has(kind)),
    sources,
    key: JSON.stringify([
      hostInstanceId,
      // Every registry change has a new revision. Only these fields can change the report.
      registered.map((row) => [
        row.runnerId,
        row.status === "online" ? row.instanceId : null,
        row.reason,
        // A rate problem names its runner when the report covers several.
        registered.length > 1 && row.displayName,
      ]),
      usageSourcesScopeKey(sources),
    ]),
  };
}

export type UsageScope = ReturnType<typeof reportScope>;

/** The runtime context already holds the machine settings of a single runner. */
export function useUsageScope() {
  const machines = useRunners();
  const runtimes = useRuntimeAvailabilityContext();
  // The memoized report view gets this list, so it changes only with the registry.
  const registered = useMemo(() => registeredOf(machines.data), [machines.data]);
  const hostInstanceId = machines.data?.hostInstanceId;
  const runners = machines.data?.runners ?? [];
  const single = runners.length === 1 && runners[0]?.status === "online";
  const targets = single ? [] : runners.filter((runner) => runner.status === "online");
  const reads = useQueries({
    queries: targets.map((target) => usageSourcesQueryOptions(target.runnerId)),
  });
  const singleScope = (
    settings: Pick<typeof runtimes, "agentRuntimes" | "runtimeProfiles" | "usageSources">,
  ) =>
    reportScope(
      hostInstanceId,
      registered,
      settings.usageSources && [settings.usageSources],
      enabledUsageRuntimes(settings.agentRuntimes, settings.runtimeProfiles),
    );
  const current = single
    ? singleScope(runtimes)
    : reportScope(
        hostInstanceId,
        registered,
        reads.map((read) => read.data ?? []),
      );
  const loaded = single
    ? runtimes.hasRuntimeSettingsSnapshot
    : reads.every((read) => !read.isPending);
  const failures = reads.flatMap((read, i) =>
    read.error ? [targets[i]!.displayName + " · " + read.error.message] : [],
  );
  return {
    ...current,
    hasRuntimeSettingsSnapshot: !!machines.data && loaded,
    isLoadingRuntimeSettings:
      machines.isPending || (single ? runtimes.isLoadingRuntimeSettings : !loaded),
    runtimeSettingsError:
      machines.error?.message ?? (single ? runtimes.runtimeSettingsError : null),
    filterErrors: failures,
    refreshRuntimeSettings: async () => {
      if (machines.error) {
        await machines.refetch({ throwOnError: true });
        return;
      }
      if (single) {
        const next = await runtimes.refreshRuntimeSettings();
        if (next) return singleScope(next);
        return;
      }
      const sources = await Promise.all(
        reads.map(async (read) => (await read.refetch()).data ?? []),
      );
      return reportScope(hostInstanceId, registered, sources);
    },
  };
}
