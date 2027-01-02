import {
  type ModelSettingsUpdateInput,
  REMOTE_MODEL_SETTINGS_CAPABILITY,
  type RunnerId,
} from "@openducktor/contracts";
import { applyModelSettingsEdit, type ModelDefaults, modelSettingsLevel } from "@openducktor/core";
import {
  type MutationState,
  type QueryClient,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useHostCapability } from "../connection/use-host-capability";
import { errorMessage } from "../lib/errors";
import { modelSettingsQueryOptions } from "../queries/model-settings";

/** The updates of `useModelSettingsEdits`. Their variables are a `ModelSettingsUpdateInput`. */
export const MODEL_SETTINGS_MUTATION_KEY = ["model-settings"] as const;
const PENDING_UPDATES = { mutationKey: MODEL_SETTINGS_MUTATION_KEY, status: "pending" } as const;

/** The updates that wait for the host, in the order of the clicks. */
export const pendingModelUpdates = (client: QueryClient): ModelSettingsUpdateInput[] =>
  client
    .getMutationCache()
    .findAll(PENDING_UPDATES)
    .flatMap(({ state }) => {
      // SAFETY: only `useModelSettingsEdits` uses this key, and its variables are an update.
      const update = state.variables as ModelSettingsUpdateInput | undefined;
      return update ? [update] : [];
    });

/** The default models that only one runner has. An on/off choice changes nothing here. */
export function useRunnerModelDefaults(runnerId: RunnerId | null): ModelDefaults | null {
  const { data } = useQuery({
    ...modelSettingsQueryOptions(),
    enabled: useHostCapability(REMOTE_MODEL_SETTINGS_CAPABILITY),
    select: (settings) => {
      if (!runnerId) return null;
      const { choices: _choices, ...defaults } = modelSettingsLevel(settings, runnerId);
      return defaults;
    },
  });
  return data ?? null;
}

/** The model settings of the host. An edit shows before the host answers. */
export function useModelSettings() {
  const isSupported = useHostCapability(REMOTE_MODEL_SETTINGS_CAPABILITY);
  const { data, error, refetch, isLoading } = useQuery({
    ...modelSettingsQueryOptions(),
    enabled: isSupported,
  });
  const pending = useMutationState<MutationState<unknown, Error, ModelSettingsUpdateInput>>({
    filters: PENDING_UPDATES,
  });
  // An edit that failed or that waits for the user drops out of this projection on its own.
  const settings = useMemo(
    () =>
      data &&
      pending.reduce(
        (current, { variables }) =>
          variables ? applyModelSettingsEdit(current, variables.edit) : current,
        data,
      ),
    [data, pending],
  );
  return {
    isSupported,
    isLoading,
    /** The settings with the edits that the host did not answer yet. */
    settings: settings ?? null,
    /** The settings that the host saved. */
    savedSettings: data ?? null,
    readError: error ? errorMessage(error) : null,
    retryRead: () => void refetch(),
  };
}
