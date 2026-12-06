import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";

import type { AgentModelCatalog, AgentModelSelection } from "../types/agent-orchestrator";
import {
  coerceVisibleSelectionToCatalog,
  isSameSelection,
  pickDefaultVisibleSelectionForCatalog,
} from "./model-selection-state";
import {
  findCatalogModel,
  normalizeCatalogSpeed,
  normalizeCatalogVariant,
  normalizeVisibleCatalogProfileId,
  pickVisibleCatalogDefaultProfileId,
  resolveSavedModelAlias,
  STANDARD_SPEED,
  withSpeed,
} from "./model-catalog-selection";
import { canChangeLiveProfile } from "./model-selection-policy";

type SendBlockReason = "model" | "profile";
type RepairChoice =
  | { selection: AgentModelSelection; blockedReason: null }
  | { selection: null; blockedReason: SendBlockReason };
type LoadedSessionSelection = {
  selectedModelSelection: AgentModelSelection | null;
  repairSelection: AgentModelSelection | null;
  blockedReason: SendBlockReason | null;
};

type LoadedSessionSelectionInput = {
  selectionCatalog: AgentModelCatalog | null;
  selectedSessionModel: AgentModelSelection | null;
  defaultSelection: AgentModelSelection | null;
  sessionRuntimeKind: RuntimeKind;
  sessionRuntimeProfileId?: RuntimeProfileId | undefined;
};

/** A saved selection that the catalog lacks as it is, with what its repair needs. */
type RepairContext = {
  catalog: AgentModelCatalog;
  savedModel: AgentModelSelection;
  savedChoice: AgentModelSelection | null;
  targetRuntimeProfileId: RuntimeProfileId;
  preservedRuntimeProfileId: RuntimeProfileId | undefined;
};

/**
 * The result that needs no default selection, or the saved selection and catalog that a repair
 * with the default selection takes.
 */
const resolveWithoutDefault = ({
  selectionCatalog,
  selectedSessionModel,
  sessionRuntimeKind,
  sessionRuntimeProfileId,
}: Omit<LoadedSessionSelectionInput, "defaultSelection">):
  | LoadedSessionSelection
  | { repair: RepairContext } => {
  if (!selectedSessionModel) {
    return {
      selectedModelSelection: null,
      repairSelection: null,
      blockedReason: selectionCatalog?.models.length === 0 ? "model" : null,
    };
  }

  if (!selectionCatalog) {
    return {
      selectedModelSelection: selectedSessionModel,
      repairSelection: null,
      blockedReason: null,
    };
  }

  if (
    selectedSessionModel.profileId &&
    selectionCatalog.profiles !== undefined &&
    (selectionCatalog.profiles?.length === 0 ||
      normalizeVisibleCatalogProfileId(selectionCatalog, selectedSessionModel.profileId) ===
        undefined)
  ) {
    return {
      selectedModelSelection: null,
      repairSelection: null,
      blockedReason: selectionCatalog.models.length > 0 ? "profile" : "model",
    };
  }

  const preservedRuntimeProfileId =
    sessionRuntimeProfileId ?? selectedSessionModel.runtimeProfileId;
  const targetRuntimeProfileId = resolveRuntimeProfileId(
    sessionRuntimeKind,
    preservedRuntimeProfileId,
  );
  const savedModel = resolveSavedModelAlias(selectionCatalog, selectedSessionModel);
  const savedCandidate =
    savedModel.runtimeProfileId === undefined && preservedRuntimeProfileId !== undefined
      ? { ...savedModel, runtimeProfileId: preservedRuntimeProfileId }
      : savedModel;
  const savedChoice = coerceSessionSelectionToCatalog({
    selectionCatalog,
    selection: savedCandidate,
    sessionRuntimeKind,
    targetRuntimeProfileId,
    preservedRuntimeProfileId,
  });
  if (savedChoice && isSameSelection(savedModel, savedChoice)) {
    return {
      selectedModelSelection: savedChoice,
      repairSelection: savedModel === selectedSessionModel ? null : savedChoice,
      blockedReason: null,
    };
  }
  return {
    repair: {
      catalog: selectionCatalog,
      savedModel,
      savedChoice,
      targetRuntimeProfileId,
      preservedRuntimeProfileId,
    },
  };
};

/** Repairs a saved selection that the catalog lacks: the saved model, the default, the catalog. */
const repairWithDefault = (
  {
    catalog,
    savedModel,
    savedChoice,
    targetRuntimeProfileId,
    preservedRuntimeProfileId,
  }: RepairContext,
  defaultSelection: AgentModelSelection | null,
  sessionRuntimeKind: RuntimeKind,
): LoadedSessionSelection => {
  const defaultChoice = coerceSessionSelectionToCatalog({
    selectionCatalog: catalog,
    selection: defaultSelection,
    sessionRuntimeKind,
    targetRuntimeProfileId,
    preservedRuntimeProfileId,
  });
  const catalogChoice = pickSessionCatalogDefaultSelection(
    catalog,
    sessionRuntimeKind,
    preservedRuntimeProfileId,
  );

  let blockedReason: SendBlockReason = "model";
  for (const selection of [savedChoice, defaultChoice, catalogChoice]) {
    const repair = pickSessionRepair(catalog, selection, savedModel);
    if (repair.selection) {
      const model = findCatalogModel(catalog, repair.selection);
      const savedSpeed = model ? normalizeCatalogSpeed(model, savedModel.speed) : undefined;
      const repairSelection = withSpeed(repair.selection, savedSpeed ?? STANDARD_SPEED);
      return {
        selectedModelSelection: repairSelection,
        repairSelection,
        blockedReason: null,
      };
    }
    if (repair.blockedReason === "profile") blockedReason = "profile";
  }

  return {
    selectedModelSelection: null,
    repairSelection: null,
    blockedReason,
  };
};

export const resolveLoadedSessionSelection = (
  input: LoadedSessionSelectionInput,
): LoadedSessionSelection => {
  const resolved = resolveWithoutDefault(input);
  if (!("repair" in resolved)) return resolved;
  return repairWithDefault(resolved.repair, input.defaultSelection, input.sessionRuntimeKind);
};

/**
 * True when the resolution of a saved session model can take the default selection. A saved
 * model that the catalog has as is needs no default, so a caller can skip its read.
 */
export const savedSessionModelNeedsDefault = (input: {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  savedSelection: AgentModelSelection | null;
  catalog: AgentModelCatalog;
}): boolean =>
  !catalogBlocksProfiles(input.runtimeKind, input.catalog) &&
  "repair" in
    resolveWithoutDefault({
      selectionCatalog: input.catalog,
      selectedSessionModel: input.savedSelection,
      sessionRuntimeKind: input.runtimeKind,
      sessionRuntimeProfileId: input.runtimeProfileId,
    });

const coerceSessionSelectionToCatalog = ({
  selectionCatalog,
  selection,
  sessionRuntimeKind,
  targetRuntimeProfileId,
  preservedRuntimeProfileId,
}: {
  selectionCatalog: AgentModelCatalog;
  selection: AgentModelSelection | null;
  sessionRuntimeKind: RuntimeKind;
  targetRuntimeProfileId: RuntimeProfileId;
  preservedRuntimeProfileId: RuntimeProfileId | undefined;
}): AgentModelSelection | null => {
  if (!selection) {
    return null;
  }
  if (selection.runtimeKind && selection.runtimeKind !== sessionRuntimeKind) {
    return null;
  }
  if (
    resolveRuntimeProfileId(sessionRuntimeKind, selection.runtimeProfileId) !==
    targetRuntimeProfileId
  ) {
    return null;
  }

  const nextSelection: AgentModelSelection = {
    ...selection,
    runtimeKind: sessionRuntimeKind,
  };
  if (preservedRuntimeProfileId !== undefined) {
    nextSelection.runtimeProfileId = preservedRuntimeProfileId;
  }
  return coerceVisibleSelectionToCatalog(selectionCatalog, nextSelection);
};

const pickSessionCatalogDefaultSelection = (
  selectionCatalog: AgentModelCatalog,
  sessionRuntimeKind: RuntimeKind,
  preservedRuntimeProfileId: RuntimeProfileId | undefined,
): AgentModelSelection | null => {
  const fallbackSelection = pickDefaultVisibleSelectionForCatalog(
    selectionCatalog,
    preservedRuntimeProfileId,
  );
  if (!fallbackSelection || fallbackSelection.runtimeKind !== sessionRuntimeKind) {
    return null;
  }
  return fallbackSelection;
};

const pickSessionRepair = (
  selectionCatalog: AgentModelCatalog,
  selection: AgentModelSelection | null,
  savedSelection: AgentModelSelection,
): RepairChoice => {
  if (!selection) {
    return { selection: null, blockedReason: "model" };
  }
  const model = findCatalogModel(selectionCatalog, selection);
  // The host keeps the saved profile when an update omits it.
  const profileId = savedSelection.profileId
    ? (normalizeVisibleCatalogProfileId(selectionCatalog, savedSelection.profileId) ??
      selection.profileId ??
      pickVisibleCatalogDefaultProfileId(selectionCatalog))
    : selection.profileId;
  if (
    (savedSelection.profileId && !profileId) ||
    (!canChangeLiveProfile(model, true) && profileId !== savedSelection.profileId)
  ) {
    return { selection: null, blockedReason: "profile" };
  }

  const variant = model ? normalizeCatalogVariant(model, selection.variant) : undefined;
  if (model && model.variants.length > 0 && !variant) {
    return { selection: null, blockedReason: "model" };
  }

  const repair: AgentModelSelection = { ...selection };
  if (variant) {
    repair.variant = variant;
  }
  if (profileId) {
    repair.profileId = profileId;
  }
  return { selection: repair, blockedReason: null };
};

const catalogBlocksProfiles = (runtimeKind: RuntimeKind, catalog: AgentModelCatalog) =>
  RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].capabilities.optionalSurfaces.supportsProfiles &&
  catalog.profiles?.length === 0;

export type SavedSessionModelDecision =
  | { kind: "keep"; selection: AgentModelSelection | null }
  | { kind: "repair"; selection: AgentModelSelection }
  | { kind: "blocked"; reason: SendBlockReason; message: string };

export const resolveSavedSessionModel = (input: {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  savedSelection: AgentModelSelection | null;
  defaultSelection: AgentModelSelection | null;
  catalog: AgentModelCatalog;
}): SavedSessionModelDecision => {
  if (catalogBlocksProfiles(input.runtimeKind, input.catalog))
    return {
      kind: "blocked",
      reason: "profile",
      message: "The Agent catalog is empty. Refresh it and select an Agent before sending.",
    };
  const resolved = resolveLoadedSessionSelection({
    selectionCatalog: input.catalog,
    selectedSessionModel: input.savedSelection,
    defaultSelection: input.defaultSelection,
    sessionRuntimeKind: input.runtimeKind,
    sessionRuntimeProfileId: input.runtimeProfileId,
  });
  if (resolved.blockedReason)
    return {
      kind: "blocked",
      reason: resolved.blockedReason,
      message:
        resolved.blockedReason === "profile"
          ? "The saved Agent is unavailable or cannot change in this session. Refresh the catalog and select an Agent, or start a new session."
          : "No valid model is available for this session. Refresh the catalog and select a model before sending.",
    };
  if (resolved.repairSelection) return { kind: "repair", selection: resolved.repairSelection };
  return { kind: "keep", selection: resolved.selectedModelSelection };
};
