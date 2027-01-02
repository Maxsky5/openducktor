import {
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  type ModelRef,
  modelRefKey,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import {
  type MutationState,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { errorMessage } from "../../lib/errors";
import {
  settingsSnapshotQueryOptions,
  writeAgentModelFavoritesToQueries,
} from "../../queries/workspace";
import type { ModelPickerFavoriteState } from "./model-picker-model";

const AGENT_MODEL_FAVORITES_MUTATION_KEY = ["agent-model-favorites"] as const;

export type AgentModelFavoritesState = ModelPickerFavoriteState & {
  isFavorite: (model: ModelRef) => boolean;
};

/** The favorites of a runner. A star applies to every profile of the runtime. */
export function useAgentModelFavorites({
  runnerId,
  saveAgentModelFavorites,
}: {
  runnerId: string | null;
  saveAgentModelFavorites: (change: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
}): AgentModelFavoritesState {
  const client = useQueryClient();
  const options = settingsSnapshotQueryOptions();
  const { data, error, refetch, isLoading } = useQuery({
    ...options,
    select: (settings) => settings.agentModelFavorites,
  });
  const mutationKey = [...AGENT_MODEL_FAVORITES_MUTATION_KEY, runnerId];
  const pending = useMutationState<MutationState<void, Error, AgentModelFavoriteEdit>>({
    filters: { mutationKey, status: "pending" },
  });
  // Project the queued clicks over confirmed settings. A failed edit drops out on its own.
  const favorites = useMemo(() => {
    if (!data) return null;
    const rows = new Map<string, AgentModelFavorite>();
    for (const row of data) {
      if (row.runnerId === runnerId) rows.set(modelRefKey(row), row);
    }
    for (const { variables } of pending) {
      if (!variables) continue;
      const { target, favorite } = variables;
      const key = modelRefKey(target);
      if (favorite) rows.set(key, target);
      else rows.delete(key);
    }
    return [...rows.values()];
  }, [data, runnerId, pending]);

  const [failure, setFailure] = useState<{ edit: AgentModelFavoriteEdit; message: string } | null>(
    null,
  );
  const { mutate } = useMutation({
    mutationKey,
    scope: { id: AGENT_MODEL_FAVORITES_MUTATION_KEY[0] },
    onError: (cause, edit) => setFailure({ edit, message: errorMessage(cause) }),
    onSuccess: (_, edit) => {
      setFailure((current) =>
        current && modelRefKey(current.edit.target) === modelRefKey(edit.target) ? null : current,
      );
    },
    mutationFn: async (change: AgentModelFavoriteEdit) => {
      const baseline = client.getQueryData<SettingsSnapshot>(options.queryKey);
      const agentModelFavorites = await saveAgentModelFavorites(change);
      const current = client.getQueryData<SettingsSnapshot>(options.queryKey);
      // A change event or a read that arrived first already holds this edit.
      if (baseline?.agentModelFavorites === current?.agentModelFavorites)
        await writeAgentModelFavoritesToQueries(client, agentModelFavorites);
    },
  });
  const isFavorite = useCallback(
    (model: ModelRef) => favorites?.some((row) => modelRefKey(row) === modelRefKey(model)) ?? false,
    [favorites],
  );
  const canMutate = Boolean(runnerId && favorites && !error);
  const failed =
    failure?.edit.target.runnerId === runnerId &&
    !pending.some(
      ({ variables }) =>
        variables && modelRefKey(failure.edit.target) === modelRefKey(variables.target),
    )
      ? failure
      : null;
  const toggleFavorite = useCallback(
    (model: ModelRef, saved: readonly ModelRef[] = []) => {
      if (!canMutate || !runnerId) return;
      const existing =
        // An older star can name an alias of the model.
        favorites?.find((row) =>
          [...saved, model].some((entry) => modelRefKey(entry) === modelRefKey(row)),
        );
      const { runtimeKind, providerId, modelId } = model;
      const target = existing ?? {
        runnerId,
        runtimeKind,
        providerId,
        modelId,
      };
      mutate({ target, favorite: !existing });
    },
    [runnerId, canMutate, favorites, mutate],
  );
  return useMemo(
    () => ({
      favorites,
      isFavorite,
      toggleFavorite,
      isLoading,
      canMutate,
      isMutationPending: pending.length > 0,
      readError: error ? errorMessage(error) : null,
      mutationError: failed?.message ?? null,
      retryRead: () => {
        void refetch();
      },
      retryMutation: () => {
        if (canMutate && failed) mutate(failed.edit);
      },
    }),
    [
      canMutate,
      error,
      failed,
      favorites,
      isFavorite,
      isLoading,
      mutate,
      pending.length,
      refetch,
      toggleFavorite,
    ],
  );
}
