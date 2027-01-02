import {
  type AgentModelCatalog,
  type AgentModelSelection,
  resolveModelSelectionForPair,
  STANDARD_SPEED,
} from "@openducktor/core";
import type { ModelDefaultDraft, RepoAgentDefaultDraft } from "../lib/repo-agent-defaults";
import type { ModelPickerValue } from "../sessions/model-selection/model-picker-model";
import type { RepoAgentDefaultInput } from "../types/session-slices";

export type RepoAgentDefaultField =
  | "runtimeKind"
  | "runtimeProfileId"
  | "providerId"
  | "modelId"
  | "variant"
  | "profileId"
  | "speed";

export const ensureDraftAgentDefault = (
  value: RepoAgentDefaultDraft | null | undefined,
): RepoAgentDefaultInput => {
  const draft: RepoAgentDefaultInput = {
    providerId: value?.providerId ?? "",
    modelId: value?.modelId ?? "",
    variant: value?.variant ?? "",
    profileId: value?.profileId ?? "",
  };
  if (value?.runtimeKind) draft.runtimeKind = value.runtimeKind;
  if (value?.runtimeProfileId) draft.runtimeProfileId = value.runtimeProfileId;
  const speed = value?.speed?.trim();
  if (speed && speed !== STANDARD_SPEED) draft.speed = speed;
  return draft;
};

export const applyRepoAgentDefaultField = <T extends RepoAgentDefaultDraft>(
  current: T,
  field: RepoAgentDefaultField,
  value: string,
): T => {
  if (field === "speed") {
    const trimmed = value.trim();
    const next: T = { ...current };
    delete next.speed;
    if (trimmed && trimmed !== STANDARD_SPEED) {
      next.speed = trimmed;
    }
    return next;
  }
  if (field === "runtimeProfileId") {
    const trimmed = value.trim();
    const next: T = { ...current };
    delete next.runtimeProfileId;
    if (trimmed) {
      next.runtimeProfileId = trimmed;
    }
    return next;
  }
  return { ...current, [field]: value };
};

export const didResetDefaultSpeed = (
  previous: { speed?: string | undefined } | null | undefined,
  next: { speed?: string | undefined } | null | undefined,
): boolean => {
  const previousSpeed = previous?.speed?.trim();
  const nextSpeed = next?.speed?.trim();
  return Boolean(
    previousSpeed &&
    previousSpeed !== STANDARD_SPEED &&
    (!nextSpeed || nextSpeed === STANDARD_SPEED),
  );
};

/** The model that a picker choice selects, from the current draft, or null for no change. */
export const selectPickedModel = (
  current: RepoAgentDefaultDraft | null,
  value: ModelPickerValue,
  targetCatalog: AgentModelCatalog,
  {
    currentCatalog,
    includeSpeed,
  }: { currentCatalog: AgentModelCatalog | null; includeSpeed: boolean },
): ModelDefaultDraft | null => {
  let currentSelection: AgentModelSelection | null = null;
  if (current?.runtimeKind) {
    const draft = ensureDraftAgentDefault(current);
    currentSelection = {
      runtimeKind: current.runtimeKind,
      providerId: draft.providerId,
      modelId: draft.modelId,
    };
    if (draft.runtimeProfileId) currentSelection.runtimeProfileId = draft.runtimeProfileId;
    if (draft.variant) currentSelection.variant = draft.variant;
    if (draft.profileId) currentSelection.profileId = draft.profileId;
    if (includeSpeed && draft.speed) currentSelection.speed = draft.speed;
  }
  const resolvedPair = resolveModelSelectionForPair({
    catalog: targetCatalog,
    currentCatalog: includeSpeed ? currentCatalog : null,
    currentSelection,
    defaultSelection: null,
    selectedModel: null,
    value,
  });
  if (!resolvedPair) {
    return null;
  }
  const nextDraft: ModelDefaultDraft = {
    runtimeKind: value.runtimeKind,
    providerId: resolvedPair.selection.providerId,
    modelId: resolvedPair.selection.modelId,
    variant: resolvedPair.selection.variant ?? "",
    profileId: resolvedPair.selection.profileId ?? "",
  };
  const nextProfileId = resolvedPair.selection.runtimeProfileId ?? value.runtimeProfileId;
  if (nextProfileId && nextProfileId !== value.runtimeKind) {
    nextDraft.runtimeProfileId = nextProfileId;
  }
  if (
    includeSpeed &&
    resolvedPair.selection.speed &&
    resolvedPair.selection.speed !== STANDARD_SPEED
  ) {
    nextDraft.speed = resolvedPair.selection.speed;
  }
  return nextDraft;
};
