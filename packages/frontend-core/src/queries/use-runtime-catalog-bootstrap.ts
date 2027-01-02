import {
  REMOTE_MODEL_SETTINGS_CAPABILITY,
  runnerSupportsWorkspace,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalog } from "@openducktor/core";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  readRuntimeProfileReadiness,
  type RuntimeStatusReadinessInput,
} from "../lib/runtime-readiness";
import { checkoutRuntimeRef } from "../sessions/agent-orchestrator/support/session-runtime-ref";
import type { ActiveWorkspace } from "../types/session-slices";
import { catalogCheckout, workspaceAccessRef } from "../workspaces/workspace-runner";
import { hasRepository } from "../workspaces/workspace-functions";
import { useRunners } from "./runners";
import { useHostClient } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import { readsServerChoices } from "../models/use-runner-model-catalogs";
import { modelSettingsQueryOptions } from "./model-settings";
import {
  type RuntimeCatalogRef,
  runnerPreviewQueryOptions,
  runtimeCatalogQueryOptions,
} from "./runtime-catalog";
import { deriveActiveRuntimeProfileTargets } from "./use-runtime-model-catalogs";

type BootstrapInput = {
  activeWorkspace: ActiveWorkspace | null;
  workspaces: readonly (ActiveWorkspace & Partial<Pick<WorkspaceRecord, "isActive">>)[];
  runtimeDefinitions: readonly RuntimeDescriptor[];
  statusForRunner: (runnerId: string) => RuntimeStatusReadinessInput;
  loadRepoRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
};

// Query observers report expiration even when no picker is mounted. A failed refresh
// keeps its models and waits for an explicit retry or the normal recovery events.
const ignoreReads = () => null;

const expiredReads = (queries: UseQueryResult[]) =>
  queries
    .filter((query) => query.isSuccess && query.isStale && !query.isFetching)
    .map((query) => query.refetch);

/**
 * Reads the model settings and the models of each online runner at startup, so a page or a picker
 * that opens later waits for nothing.
 */
export function useRuntimeCatalogBootstrap({
  activeWorkspace,
  workspaces,
  runtimeDefinitions,
  statusForRunner,
  loadRepoRuntimeCatalog,
}: BootstrapInput): void {
  const host = useHostClient();
  const hasModelSettings = useHostCapability(REMOTE_MODEL_SETTINGS_CAPABILITY);
  const { data } = useRunners();
  // A load knows the workspaces one render before the app selects the saved one.
  const active = activeWorkspace ?? workspaces.find(({ isActive }) => isActive) ?? null;
  const kinds = runtimeDefinitions.map(({ kind }) => kind);
  const queries = (data?.runners ?? []).flatMap((runner) => {
    const { runnerId, status } = runner;
    if (status !== "online") return [];
    // A selected No project loads its models without a folder, as its drafts read them.
    const checkout =
      active && !hasRepository(active) && runnerSupportsWorkspace(runner, active.workspaceId)
        ? workspaceAccessRef(active, runnerId)
        : catalogCheckout(runnerId, workspaces, active);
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
  // A preview starts a process on its runner, so only a new view reads it again.
  const previews = (data?.runners ?? []).flatMap((runner) => {
    const { runnerId, status } = runner;
    if (status !== "online" || !readsServerChoices(runner)) return [];
    if (catalogCheckout(runnerId, workspaces, active)) return [];
    const profiles = Object.values(statusForRunner(runnerId).profilesById ?? {});
    if (!profiles.length) return [];
    return deriveActiveRuntimeProfileTargets(profiles, kinds).map(
      ({ runtimeKind, runtimeProfileId, executablePath }) =>
        runnerPreviewQueryOptions(host, runnerId, runtimeKind, runtimeProfileId, executablePath),
    );
  });
  useQueries({ queries: previews, combine: ignoreReads });
  useQueries({
    queries: [{ ...modelSettingsQueryOptions(), enabled: hasModelSettings }],
    combine: ignoreReads,
  });
  const expired = useQueries({ queries, combine: expiredReads });
  useEffect(() => {
    for (const refetch of expired) void refetch({ cancelRefetch: false });
  }, [expired]);
}
