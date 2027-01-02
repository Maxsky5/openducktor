import { type WorkspaceSession, workspaceSessionReadDirectory } from "@openducktor/contracts";
import { useMemo } from "react";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { RuntimeCatalogRef } from "@openducktor/frontend-core/queries/runtime-catalog";
import { useRuntimeModelCatalogQuery } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { SessionModelTarget } from "./workspace-session-model-resources";

/** Keeps catalog reads and model writes bound to the saved chat target. */
export function useWorkspaceSessionModelTarget({
  workspaceId,
  enabled,
  record,
  identity,
  selection,
  updateDraft,
  update,
}: {
  workspaceId: string;
  enabled: boolean;
  record: WorkspaceSession;
  identity: SessionModelTarget["identity"];
  selection: SessionModelTarget["selection"];
  updateDraft: NonNullable<SessionModelTarget["updateDraft"]>;
  update: SessionModelTarget["update"];
}): SessionModelTarget {
  const runnerId = record.runnerId;
  const runtimeKind = record.runtimeKind;
  const runtimeProfileId = record.runtimeProfileId;
  const workingDirectory = workspaceSessionReadDirectory(record);
  const runtimeRef = useMemo<RuntimeCatalogRef>(() => {
    const ref: RuntimeCatalogRef = { runnerId, workspaceId, runtimeKind };
    if (workingDirectory !== null) ref.workingDirectory = workingDirectory;
    if (runtimeProfileId) {
      ref.runtimeProfileId = runtimeProfileId;
    }
    return ref;
  }, [runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory]);
  const { loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const { catalog, error, isLoading, retry } = useRuntimeModelCatalogQuery({
    enabled,
    runtimeRef,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  return useMemo(() => {
    const target: SessionModelTarget = {
      identity,
      runtimeKind,
      runtimeRef,
      updateDraft,
      selection,
      catalog,
      isLoading,
      error,
      retry,
      update,
    };
    if (runtimeProfileId) {
      target.runtimeProfileId = runtimeProfileId;
    }
    return target;
  }, [
    identity,
    runtimeKind,
    runtimeProfileId,
    runtimeRef,
    updateDraft,
    selection,
    catalog,
    isLoading,
    error,
    retry,
    update,
  ]);
}
