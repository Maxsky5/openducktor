import { useRunnerSelection } from "./runners";
import type {
  AgentRuntimes,
  RuntimeExecutableCheckResult,
  RuntimeKind,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import { knownRuntimeKindValues } from "@openducktor/contracts";
import { matchQuery, notifyManager, useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import { runtimeExecutableQueryOptions, runtimeQueryKeys } from "./runtime";

export type RuntimeExecutableValidationResult = RuntimeExecutableCheckResult & {
  requestedPath: string;
};

export type RuntimeExecutableValidationState = {
  results: RuntimeExecutableValidationResult[];
  checkingRuntimeKinds: RuntimeKind[];
  error: Error | null;
  refetch: () => Promise<void>;
};

type ExecutableInput = { kind: RuntimeKind; path: string; enabled: boolean };

const buildExecutableInputs = (
  runtimes: AgentRuntimes | null,
  profiles?: readonly RuntimeProfileSettings[] | undefined,
): ExecutableInput[] => {
  const byKey = new Map<string, ExecutableInput>();
  const add = (kind: RuntimeKind, path: string, enabled: boolean) => {
    const key = `${kind}\0${path}`;
    const existing = byKey.get(key);
    if (existing) {
      if (enabled) existing.enabled = true;
      return;
    }
    byKey.set(key, { kind, path, enabled });
  };

  if (profiles && profiles.length > 0) {
    for (const profile of profiles) {
      add(profile.runtimeKind, profile.executablePath, profile.enabled);
    }
  }
  for (const kind of knownRuntimeKindValues) {
    const hasProfile = profiles?.some((profile) => profile.runtimeKind === kind) ?? false;
    if (!hasProfile) {
      add(kind, runtimes?.[kind].executablePath ?? "", runtimes?.[kind].enabled === true);
    }
  }
  return [...byKey.values()];
};

/**
 * The runtime kinds that validate another executable path now. A kind waits for that check to end
 * before it validates its current path. One query cache subscription serves every kind.
 */
const useKindsValidatingOtherPaths = (
  runnerId: string | null,
  inputs: ExecutableInput[],
): ReadonlySet<RuntimeKind> => {
  const queryClient = useQueryClient();
  // Only the events of validation queries can change the busy kinds. The other events, such as
  // the options update of each `useQuery` render, schedule no read.
  const subscribe = useCallback(
    (onChange: () => void) => {
      const scheduleChange = notifyManager.batchCalls(onChange);
      const validations = { queryKey: runtimeQueryKeys.executableValidations() };
      return queryClient.getQueryCache().subscribe((event) => {
        if (matchQuery(validations, event.query)) scheduleChange();
      });
    },
    [queryClient],
  );
  const pathsByKind = useMemo(() => {
    const map = new Map<RuntimeKind, Set<unknown>>();
    for (const { kind, path } of inputs) {
      let set = map.get(kind);
      if (!set) {
        set = new Set();
        map.set(kind, set);
      }
      set.add(path);
    }
    return map;
  }, [inputs]);
  const readBusyKinds = () =>
    knownRuntimeKindValues
      .filter((kind) => {
        const currentPaths = pathsByKind.get(kind);
        if (!currentPaths) return false;
        return (
          queryClient.isFetching({
            queryKey: runtimeQueryKeys.executableKind(runnerId, kind),
            predicate: (query) => !currentPaths.has(query.queryKey.at(-1)),
          }) > 0
        );
      })
      .join(" ");
  const busyKinds = useSyncExternalStore(subscribe, readBusyKinds, readBusyKinds);
  return useMemo(() => {
    const busy = new Set(busyKinds.split(" "));
    return new Set(knownRuntimeKindValues.filter((kind) => busy.has(kind)));
  }, [busyKinds]);
};

export const useRuntimeExecutableValidation = (
  runtimes: AgentRuntimes | null,
  enabled: boolean,
  profiles?: readonly RuntimeProfileSettings[] | undefined,
  selected?: string | null,
): RuntimeExecutableValidationState => {
  const queryClient = useQueryClient();
  const target = useRunnerSelection(undefined, null, selected);
  const runnerId = target.ready ? target.runnerId : null;
  const inputs = useMemo(() => buildExecutableInputs(runtimes, profiles), [profiles, runtimes]);
  const kindsValidatingOtherPaths = useKindsValidatingOtherPaths(runnerId, inputs);
  const queries = useQueries({
    queries: inputs.map(({ kind, path }) => ({
      ...runtimeExecutableQueryOptions(runnerId, kind, path),
      enabled: !!runnerId && enabled && runtimes !== null && !kindsValidatingOtherPaths.has(kind),
    })),
  });
  const results = inputs.flatMap(({ kind, path, enabled: isEnabled }, index) => {
    const query = queries[index];
    if (query?.data) return [{ ...query.data, requestedPath: path }];
    if (!query?.error || !isEnabled) return [];
    return [
      {
        kind,
        path,
        ok: false,
        version: null,
        error: errorMessage(query.error),
        requestedPath: path,
      },
    ];
  });
  const checking = new Set<RuntimeKind>();
  let error: Error | null = null;
  for (const [index, input] of inputs.entries()) {
    const query = queries[index];
    if (!input.enabled || !query) continue;
    if (runnerId && (query.isPending || query.isFetching)) checking.add(input.kind);
    if (runtimes) error ??= query.error;
  }
  const checkingRuntimeKinds = knownRuntimeKindValues.filter((kind) => checking.has(kind));

  return {
    results,
    checkingRuntimeKinds,
    error,
    refetch: async () => {
      const failedInputs = inputs.filter((_, index) => queries[index]?.error !== null);
      const inputsToRefetch = failedInputs.length > 0 ? failedInputs : inputs;
      await Promise.all(
        inputsToRefetch.map(({ kind, path }) =>
          queryClient.refetchQueries({
            queryKey: runtimeQueryKeys.executable(runnerId, kind, path),
            exact: true,
            type: "active",
          }),
        ),
      );
    },
  };
};
