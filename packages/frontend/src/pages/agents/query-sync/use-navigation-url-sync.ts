import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  taskRouteStateSchema,
  readTaskRouteIntent,
  writeTaskRouteIntent,
} from "./task-route-intent";
import type { SetURLSearchParams } from "react-router";
import {
  type AgentStudioNavigationState,
  type AgentStudioQueryUpdate,
  applyQueryUpdateToNavigationState,
  buildSearchParamsFromNavigationState,
  isSameNavigationState,
  parseNavigationStateFromSearchParams,
} from "./agent-studio-navigation";

type UseNavigationUrlSyncArgs = {
  workspaceId: string | null;
  initialNavigation?: AgentStudioNavigationState;
  locationKey: string;
  locationState?: unknown;
  navigationType: "POP" | "PUSH" | "REPLACE";
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  enabled?: boolean;
};

type UseNavigationUrlSyncResult = {
  navigation: AgentStudioNavigationState;
  setNavigation: (
    update: (current: AgentStudioNavigationState) => AgentStudioNavigationState,
  ) => void;
  updateQuery: (updates: AgentStudioQueryUpdate) => void;
  /** Writes a user-initiated selection change directly to the router URL without re-rendering this view first. */
  writeQueryNow: (updates: AgentStudioQueryUpdate) => void;
};

export function useNavigationUrlSync({
  workspaceId,
  initialNavigation,
  locationKey,
  locationState,
  navigationType,
  searchParams,
  setSearchParams,
  enabled = true,
}: UseNavigationUrlSyncArgs): UseNavigationUrlSyncResult {
  const routeState = useMemo(() => {
    const parsed = taskRouteStateSchema.safeParse(locationState);
    return parsed.success ? parsed.data : {};
  }, [locationState]);
  const [scope, setScope] = useState(() => ({ workspaceId, searchParams, initialNavigation }));
  const waitsForInitialWriteRef = useRef(false);
  const latestSearchParamsRef = useRef(searchParams);
  const pendingSearchParamWritesRef = useRef<Array<{ key: string; keepSessionless: boolean }>>([]);
  const searchKey = toCanonicalSearchParamsKey(searchParams);
  const [snapshot, setSnapshot] = useState(() => ({
    enabled,
    address: { locationKey, locationState: routeState, navigationType, searchKey, searchParams },
    navigation:
      initialNavigation ??
      readTaskRouteIntent(
        parseNavigationStateFromSearchParams(searchParams),
        workspaceId,
        routeState,
      ),
  }));
  const ownedNavigation = readTaskRouteIntent(
    parseNavigationStateFromSearchParams(searchParams),
    workspaceId,
    routeState,
  );
  const workspaceChanged = scope.workspaceId !== workspaceId;
  const enabledResyncNeeded =
    snapshot.enabled !== enabled && !isSameNavigationState(snapshot.navigation, ownedNavigation);
  let currentSnapshot = snapshot;
  if (
    workspaceChanged ||
    enabledResyncNeeded ||
    snapshot.address.locationState !== routeState ||
    snapshot.address.locationKey !== locationKey ||
    snapshot.address.navigationType !== navigationType ||
    snapshot.address.searchKey !== searchKey
  ) {
    // A delayed echo must not replace a newer local selection. External routes
    // must reach the selection controller in this render, before its effects run.
    const isOwnWrite =
      !workspaceChanged &&
      navigationType === "REPLACE" &&
      pendingSearchParamWritesRef.current.some(
        (write) =>
          write.key === searchKey &&
          write.keepSessionless === Boolean(ownedNavigation.keepSessionless),
      );
    currentSnapshot = {
      enabled,
      address: { locationKey, locationState: routeState, navigationType, searchKey, searchParams },
      navigation: enabledResyncNeeded
        ? ownedNavigation
        : workspaceChanged
          ? (initialNavigation ?? ownedNavigation)
          : isOwnWrite
            ? snapshot.navigation
            : ownedNavigation,
    };
    setSnapshot(currentSnapshot);
  }
  if (workspaceChanged) {
    setScope({ workspaceId, searchParams, initialNavigation });
  }
  const { address, navigation } = currentSnapshot;

  useLayoutEffect(() => {
    latestSearchParamsRef.current = new URLSearchParams(scope.searchParams);
    pendingSearchParamWritesRef.current = [];
    waitsForInitialWriteRef.current =
      scope.initialNavigation !== undefined &&
      !isSameNavigationState(
        scope.initialNavigation,
        parseNavigationStateFromSearchParams(scope.searchParams),
      );
  }, [scope]);

  const latestWriteContextRef = useRef({
    enabled,
    navigation,
    workspaceId,
    locationState: address.locationState,
    searchParams: address.searchParams,
    setSearchParams,
  });
  useLayoutEffect(() => {
    latestWriteContextRef.current = {
      enabled,
      navigation,
      workspaceId,
      locationState: address.locationState,
      searchParams: address.searchParams,
      setSearchParams,
    };
  }, [
    address.locationState,
    address.searchParams,
    enabled,
    navigation,
    setSearchParams,
    workspaceId,
  ]);

  const setNavigation = useCallback<UseNavigationUrlSyncResult["setNavigation"]>((update) => {
    setSnapshot((current) => {
      if (!latestWriteContextRef.current.enabled) return current;
      const next = update(current.navigation);
      return isSameNavigationState(current.navigation, next)
        ? current
        : { ...current, enabled: true, navigation: next };
    });
  }, []);

  const updateQuery = useCallback(
    (updates: AgentStudioQueryUpdate): void => {
      setNavigation((current) => applyQueryUpdateToNavigationState(current, updates));
    },
    [setNavigation],
  );

  useLayoutEffect(() => {
    if (enabled) return;
    pendingSearchParamWritesRef.current = [];
    latestSearchParamsRef.current = new URLSearchParams(address.searchParams);
    waitsForInitialWriteRef.current = false;
  }, [address.searchParams, enabled]);

  useLayoutEffect(() => {
    const currentSearchParamsKey = address.searchKey;
    if (
      waitsForInitialWriteRef.current &&
      currentSearchParamsKey === toCanonicalSearchParamsKey(scope.searchParams)
    ) {
      return;
    }
    waitsForInitialWriteRef.current = false;

    const pendingWriteIndex =
      address.navigationType === "REPLACE"
        ? pendingSearchParamWritesRef.current.findIndex(
            (write) =>
              write.key === currentSearchParamsKey &&
              write.keepSessionless === Boolean(ownedNavigation.keepSessionless),
          )
        : -1;
    if (pendingWriteIndex !== -1) {
      pendingSearchParamWritesRef.current.splice(pendingWriteIndex, 1);

      if (pendingSearchParamWritesRef.current.length === 0) {
        latestSearchParamsRef.current = new URLSearchParams(address.searchParams);
      }
      return;
    }

    pendingSearchParamWritesRef.current = [];
    latestSearchParamsRef.current = new URLSearchParams(address.searchParams);
  }, [address, ownedNavigation.keepSessionless, scope]);

  useEffect(() => {
    if (!enabled) return;
    const write = resolveNavigationUrlWrite({
      baseParams: latestSearchParamsRef.current,
      committedSearchParams: address.searchParams,
      locationState: address.locationState,
      workspaceId,
      nextNavigation: navigation,
    });
    if (!write) return;

    const pending = pendingSearchParamWritesRef.current.at(-1);
    if (pending?.key === write.nextKey && pending.keepSessionless === write.keepSessionless) {
      return;
    }

    latestSearchParamsRef.current = new URLSearchParams(write.nextParams);
    pendingSearchParamWritesRef.current.push({
      key: write.nextKey,
      keepSessionless: write.keepSessionless,
    });
    setSearchParams(write.nextParams, {
      replace: true,
      state: write.nextState,
    });
  }, [
    address.locationState,
    address.searchParams,
    enabled,
    navigation,
    scope,
    setSearchParams,
    workspaceId,
  ]);

  const writeQueryNow = useCallback((updates: AgentStudioQueryUpdate): void => {
    const ctx = latestWriteContextRef.current;
    if (!ctx.enabled) return;
    const write = resolveNavigationUrlWrite({
      baseParams: latestSearchParamsRef.current,
      committedSearchParams: ctx.searchParams,
      locationState: ctx.locationState,
      workspaceId: ctx.workspaceId,
      nextNavigation: applyQueryUpdateToNavigationState(ctx.navigation, updates),
    });
    if (!write) return;
    ctx.setSearchParams(write.nextParams, {
      replace: true,
      state: write.nextState,
    });
  }, []);

  return {
    navigation,
    setNavigation,
    updateQuery,
    writeQueryNow,
  };
}

function resolveNavigationUrlWrite({
  baseParams,
  committedSearchParams,
  locationState,
  workspaceId,
  nextNavigation,
}: {
  baseParams: URLSearchParams;
  committedSearchParams: URLSearchParams;
  locationState: ReturnType<typeof taskRouteStateSchema.parse>;
  workspaceId: string | null;
  nextNavigation: AgentStudioNavigationState;
}) {
  const nextParams = buildSearchParamsFromNavigationState(baseParams, nextNavigation);
  const currentKey = toCanonicalSearchParamsKey(baseParams);
  const nextKey = toCanonicalSearchParamsKey(nextParams);
  const owned = readTaskRouteIntent(
    parseNavigationStateFromSearchParams(committedSearchParams),
    workspaceId,
    locationState,
  );
  const keepSessionless = Boolean(nextNavigation.keepSessionless);
  if (nextKey === currentKey && keepSessionless === Boolean(owned.keepSessionless)) {
    return null;
  }
  return {
    nextParams,
    nextKey,
    keepSessionless,
    nextState: writeTaskRouteIntent(nextNavigation, workspaceId, locationState),
  };
}

const toCanonicalSearchParamsKey = (searchParams: URLSearchParams): string => {
  const sortedEntries = Array.from(searchParams.entries()).sort((left, right) => {
    if (left[0] === right[0]) {
      return left[1].localeCompare(right[1]);
    }
    return left[0].localeCompare(right[0]);
  });

  return new URLSearchParams(sortedEntries).toString();
};
