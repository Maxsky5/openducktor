import {
  resolveRuntimeProfileId,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import type { RuntimeCatalogRef } from "@openducktor/frontend-core/queries/runtime-catalog";
import {
  buildLockedSessionModelPickerRuntimes,
  type ModelPickerRuntime,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";

export type SessionModelTarget = {
  identity: AgentSessionIdentity | null;
  runtimeKind?: AgentSessionIdentity["runtimeKind"];
  runtimeProfileId?: RuntimeProfileId | undefined;
  /** The runtime profile and directory of the catalog that the session uses. */
  runtimeRef: RuntimeCatalogRef;
  updateDraft: (selection: AgentModelSelection | null) => Promise<void> | void;
  selection: AgentModelSelection | null;
  catalog: AgentModelCatalog | null;
  isLoading: boolean;
  error: string | null;
  retry: () => Promise<void>;
  update: (
    identity: AgentSessionIdentity,
    selection: AgentModelSelection | null,
  ) => Promise<void> | void;
};

/** The runtimes of the model picker of a chat. Only the runtime profile of its session has a catalog. */
export function projectWorkspaceModelResources(
  definitions: readonly ModelPickerRuntime["descriptor"][],
  availableDefinitions: readonly ModelPickerRuntime["descriptor"][],
  session: SessionModelTarget,
  profiles: readonly RuntimeProfileEntry[] = [],
) {
  const availableKinds = new Set(availableDefinitions.map((definition) => definition.kind));
  const sessionRuntimeKind = session.identity?.runtimeKind ?? session.runtimeKind;
  const runtimeKind = sessionRuntimeKind ?? session.selection?.runtimeKind ?? null;
  const sessionRuntimeProfileId = sessionRuntimeKind
    ? resolveRuntimeProfileId(
        sessionRuntimeKind,
        session.runtimeProfileId ??
          session.runtimeRef.runtimeProfileId ??
          session.selection?.runtimeProfileId,
      )
    : undefined;
  const runtimes = buildLockedSessionModelPickerRuntimes({
    runtimeDefinitions: definitions,
    availableKinds,
    sessionRuntimeKind,
    sessionRuntimeProfileId,
    profiles,
    catalog: session.catalog,
    isLoading: session.isLoading,
    error: session.error,
    unavailableReason: "Session model catalog is unavailable.",
    retry: session.retry,
  });
  return {
    runtimes,
    catalog: session.catalog,
    runtimeKind,
    sessionRuntimeKind,
    sessionRuntimeProfileId,
    supportsProfiles:
      definitions.find((entry) => entry.kind === runtimeKind)?.capabilities.optionalSurfaces
        .supportsProfiles ?? false,
    isLoading: session.isLoading,
  };
}
