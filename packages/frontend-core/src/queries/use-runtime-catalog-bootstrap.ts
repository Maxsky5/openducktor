import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalog, RuntimeWorkingDirectoryRef } from "@openducktor/core";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  readRuntimeProfileReadiness,
  type RuntimeStatusReadinessInput,
} from "../lib/runtime-readiness";
import { checkoutRuntimeRef } from "../sessions/agent-orchestrator/support/session-runtime-ref";
import type { ActiveWorkspace } from "../types/session-slices";
import { catalogCheckout } from "../workspaces/workspace-runner";
import { useRunners } from "./runners";
import { runtimeCatalogQueryOptions } from "./runtime-catalog";
import { deriveActiveRuntimeProfileTargets } from "./use-runtime-model-catalogs";

type BootstrapInput = {
  activeWorkspace: ActiveWorkspace | null;
  workspaces: readonly (ActiveWorkspace & Partial<Pick<WorkspaceRecord, "isActive">>)[];
  runtimeDefinitions: readonly RuntimeDescriptor[];
  statusForRunner: (runnerId: string) => RuntimeStatusReadinessInput;
  loadRepoRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
};

// Query observers report expiration even when no picker is mounted. A failed refresh
// keeps its models and waits for an explicit retry or the normal recovery events.
const expiredReads = (queries: UseQueryResult[]) =>
  queries
    .filter((query) => query.isSuccess && query.isStale && !query.isFetching)
    .map((query) => query.refetch);

export function useRuntimeCatalogBootstrap({
  activeWorkspace,
  workspaces,
  runtimeDefinitions,
  statusForRunner,
  loadRepoRuntimeCatalog,
}: BootstrapInput): void {
  const { data } = useRunners();
  // A load knows the workspaces one render before the app selects the saved one.
  const active = activeWorkspace ?? workspaces.find(({ isActive }) => isActive) ?? null;
  const kinds = runtimeDefinitions.map(({ kind }) => kind);
  const queries = (data?.runners ?? []).flatMap(({ runnerId, status }) => {
    if (status !== "online") return [];
    const checkout = catalogCheckout(runnerId, workspaces, active);
    if (!checkout) return [];
    const owner = statusForRunner(runnerId);
    return deriveActiveRuntimeProfileTargets(
      Object.values(owner.profilesById ?? {}),
      kinds,
    ).flatMap(({ runtimeKind, runtimeProfileId }) => {
      const definition = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind];
      if (readRuntimeProfileReadiness(owner, definition, runtimeProfileId).state !== "ready")
        return [];
      const ref = checkoutRuntimeRef(checkout, {
        runtimeKind,
        runtimeProfileId: runtimeProfileId === runtimeKind ? undefined : runtimeProfileId,
      });
      return [runtimeCatalogQueryOptions(ref, loadRepoRuntimeCatalog)];
    });
  });
  const expired = useQueries({ queries, combine: expiredReads });
  useEffect(() => {
    for (const refetch of expired) void refetch({ cancelRefetch: false });
  }, [expired]);
}
