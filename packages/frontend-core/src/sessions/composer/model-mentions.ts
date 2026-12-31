import {
  type ModelTarget,
  type MentionedModel,
  type RuntimeProfileEntry,
  formatModelMention,
  isDefaultRuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import { findCatalogModel } from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { connectionHost } from "../../connection/client-connection";
import { modelProfileName } from "../../lib/runtime-profile-labels";
import {
  type RuntimeModelCatalogQueryResource,
  useRuntimeModelCatalogs,
} from "../../queries/use-runtime-model-catalogs";
import type { RunnerRuntimeStatus } from "../../types/session-slices";
import { useOptionalHostRuntimeStatus, useHostRuntimeProfiles } from "../session-contexts";
import type { SessionMentionScope } from "./session-mentions";

export type ModelMenuItem = {
  kind: "model";
  id: string;
  label: string;
  profileName: string;
  providerName: string;
  harness: string;
  target: MentionedModel;
};

const labelMatchesId = (label: string, id: string) =>
  label.toLowerCase().replaceAll(" ", "-") === id.toLowerCase();

export function modelMenuText({
  label,
  target,
  profileName,
  providerName,
  harness,
}: ModelMenuItem) {
  const subtitle = [harness, profileName];
  const description = labelMatchesId(label, target.modelId) ? null : target.modelId;
  if (providerName.toLowerCase() !== harness.toLowerCase()) subtitle.push(providerName);
  return {
    title: label,
    subtitle: subtitle.join(" · "),
    description,
    accessibilityLabel: [`Model ${label}`, ...subtitle, description].filter(Boolean).join(", "),
  };
}

export type ModelMentionResults = {
  items: ModelMenuItem[];
  isLoading: boolean;
  error: string | null;
  notice: string | null;
  retry?: () => void;
};
const empty: ModelMentionResults = { items: [], isLoading: false, error: null, notice: null };
const matches = (term: string, ...names: string[]): boolean =>
  names.some((name) => name.toLowerCase().includes(term));

export function findModelMentions(
  query: string,
  profiles: readonly RuntimeProfileEntry[],
  resources: readonly RuntimeModelCatalogQueryResource[],
): ModelMentionResults {
  const term = query.trim().toLowerCase();
  if (!term) return empty;
  const separator = term.lastIndexOf(":");
  const name = separator < 0 ? term : term.slice(0, separator);
  const qualifier = separator < 0 ? "" : term.slice(separator + 1);
  const items: ModelMenuItem[] = [];
  const failed: string[] = [];
  const retries: RuntimeModelCatalogQueryResource["retry"][] = [];
  let isLoading = false;
  let hasChoices = false;
  let scopeFound = false;
  for (const {
    runtimeProfileId,
    runtimeKind,
    catalog,
    isLoading: loading,
    error,
    unavailableReason,
    retry,
  } of resources) {
    const harness = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
    const profileName = modelProfileName(runtimeKind, runtimeProfileId, profiles);
    const inScope = matches(qualifier, runtimeKind, harness, runtimeProfileId, profileName);
    if (inScope) {
      scopeFound = true;
      if (loading) isLoading = true;
      else if (error || unavailableReason || !catalog) {
        failed.push(harness + " · " + profileName);
        if (error && !unavailableReason) retries.push(retry);
      }
    }
    // A failed refresh keeps the last enabled choices. Saving a model exclusion clears this cache.
    if (unavailableReason || !catalog) continue;
    if (inScope && catalog.models.length) hasChoices = true;
    for (const { modelId, modelName, providerId, providerName, variants } of catalog.models) {
      // A model ID can contain a colon. An exact literal search must still find it.
      const matchesScope = inScope && matches(name, modelId, modelName);
      if (!matchesScope && (separator < 0 || !matches(term, modelId, modelName))) continue;
      const target = { runtimeKind, runtimeProfileId, modelId, providerId, efforts: variants };
      items.push({
        kind: "model",
        id: formatModelMention(target),
        target,
        label: modelName,
        profileName,
        providerName: labelMatchesId(providerName, providerId)
          ? providerName
          : `${providerName} (${providerId})`,
        harness,
      });
    }
  }
  const error = failed.length
    ? `Could not load models for ${failed.join(", ")}. Check the runtime settings.`
    : null;
  let notice: string | null = null;
  if (!items.length && !isLoading && !error) {
    if (!hasChoices && (scopeFound || !resources.length)) {
      notice = "Enable models in Settings > Agent runtimes.";
    } else if (qualifier) {
      notice = "No models match this search.";
    }
  }
  const result: ModelMentionResults = { items, isLoading, error, notice };
  if (retries.length)
    result.retry = () => {
      for (const retry of retries) void retry();
    };
  return result;
}

export const MODEL_UNAVAILABLE_GUIDANCE = "Model unavailable. Type @ to choose an enabled model.";

export function modelLabelWithProfile(
  { runtimeKind, runtimeProfileId }: ModelTarget,
  name: string,
  profiles: readonly RuntimeProfileEntry[],
) {
  if (isDefaultRuntimeProfileId(runtimeKind, runtimeProfileId)) return name;
  return `${name} · ${modelProfileName(runtimeKind, runtimeProfileId, profiles)}`;
}

export function modelMentionDisplay(
  target: ModelTarget,
  resources: readonly RuntimeModelCatalogQueryResource[] | null,
  profiles: readonly RuntimeProfileEntry[],
) {
  if (!resources) return;
  const { runtimeKind, runtimeProfileId } = target;
  const match = resources.find(
    (resource) =>
      resource.runtimeProfileId === runtimeProfileId &&
      resource.runtimeKind === runtimeKind &&
      resource.isEnabled &&
      !resource.unavailableReason,
  );
  if (match?.isLoading) return;
  const model = match && findCatalogModel(match.catalog, target);
  return {
    label: modelLabelWithProfile(target, model?.modelName ?? target.modelId, profiles),
    unavailable: !model,
  };
}

type ModelMentionCatalogs = {
  profiles: readonly RuntimeProfileEntry[];
  resources: RuntimeModelCatalogQueryResource[] | null;
  status: RunnerRuntimeStatus | null;
};

export function useModelMentionCatalogs(
  scope: SessionMentionScope | null,
  requested: "all" | readonly ModelTarget[],
): ModelMentionCatalogs {
  const client = useQueryClient();
  const runnerId = scope?.modelCheckout?.runnerId;
  const profiles = useHostRuntimeProfiles(runnerId);
  const status = useOptionalHostRuntimeStatus(runnerId);
  // Live events can populate a partial snapshot before the baseline arrives.
  const checkout = status?.snapshot && status.isCurrent ? scope?.modelCheckout : null;
  const targets = checkout
    ? profiles
        .filter(
          ({ id, runtimeKind, status, removed }) =>
            !removed &&
            status?.enabled &&
            (requested === "all" ||
              requested.some(
                (target) => target.runtimeProfileId === id && target.runtimeKind === runtimeKind,
              )),
        )
        .map(({ id, runtimeKind }) => ({ runtimeProfileId: id, runtimeKind }))
    : [];
  const { resources } = useRuntimeModelCatalogs({
    runtimeProfiles: targets,
    checkout: checkout ?? null,
    workingDirectory: scope?.workingDirectory,
    enabledProfileIds: targets.map((target) => target.runtimeProfileId),
    loadRuntimeCatalog: (ref) => connectionHost(client).agentRuntimeLoadCatalog(ref),
  });
  return { profiles, resources: checkout ? resources : null, status };
}

export function useModelMentionDisplay(scope: SessionMentionScope | null, target: ModelTarget) {
  const { resources, profiles } = useModelMentionCatalogs(scope, [target]);
  return modelMentionDisplay(target, resources, profiles);
}

export function useModelMentionResults(
  scope: SessionMentionScope | null,
  query: string | null,
): ModelMentionResults {
  const enabled = !!(scope?.modelCheckout && query);
  const { profiles, resources, status } = useModelMentionCatalogs(scope, enabled ? "all" : []);
  return useMemo(() => {
    if (!enabled || !query) return empty;
    if (resources) return findModelMentions(query, profiles, resources);
    if (status?.isRefreshing) return { ...empty, isLoading: true };
    const error = status?.readError ?? status?.streamError;
    return status && error
      ? { ...empty, error: `Could not load runtime profiles. ${error}`, retry: status.refresh }
      : { ...empty, isLoading: true };
  }, [enabled, profiles, query, resources, status]);
}
