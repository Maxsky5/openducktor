import {
  type AgentRuntimes,
  type UsageSource,
  type RuntimeProfileSettings,
  type RunnersListResult,
  type RuntimeKind,
  isRuntimeConfiguredAndEnabled,
  isRuntimeProfileConfiguredAndEnabled,
} from "@openducktor/contracts";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { usageSourcesQueryOptions } from "@openducktor/frontend-core/queries/usage";
import { useQueries } from "@tanstack/react-query";
import { isDefaultProfileName, USAGE_RUNTIMES } from "./usage-format";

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

function reportScope(
  registry: RunnersListResult | undefined,
  inventory: readonly (readonly UsageSource[])[] | undefined,
  configured?: RuntimeKind[],
) {
  const registered = registry?.runners.filter((row) => row.status !== "revoked") ?? [];
  const online = registered.filter((row) => row.status === "online");
  const showRunner = registered.length > 1;
  const sources = inventory?.flatMap((items, index) => {
    const runner = online[index]!;
    return items.map((source) => ({
      ...source,
      id: runner.runnerId + ":" + source.id,
      runtimeProfileNames: showRunner
        ? source.runtimeProfileNames.map((name) =>
            isDefaultProfileName(source.runtimeKind, name)
              ? runner.displayName
              : `${runner.displayName} · ${name}`,
          )
        : source.runtimeProfileNames,
    }));
  });
  const kinds = new Set(sources?.map((row) => row.runtimeKind));
  return {
    showRunner,
    runtimes: configured ?? USAGE_RUNTIMES.filter((kind) => kinds.has(kind)),
    sources,
    key: JSON.stringify([
      registry?.hostInstanceId,
      // Every registry change has a new revision. Only these fields can change the report.
      registered.map((row) => [
        row.runnerId,
        row.status === "online" ? row.instanceId : null,
        row.reason,
        showRunner && row.displayName,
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
      machines.data,
      settings.usageSources && [settings.usageSources],
      enabledUsageRuntimes(settings.agentRuntimes, settings.runtimeProfiles),
    );
  const current = single
    ? singleScope(runtimes)
    : reportScope(
        machines.data,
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
    runners,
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
      return reportScope(machines.data, sources);
    },
  };
}
