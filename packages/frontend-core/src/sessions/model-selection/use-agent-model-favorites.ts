import {
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  type ModelProfileRef,
  modelProfileKey,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { errorMessage } from "../../lib/errors";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { AGENT_MODEL_FAVORITES_MUTATION_KEY } from "./agent-model-favorites";
import type { ModelPickerFavoriteState } from "./model-picker-model";

export type AgentModelFavoritesState = ModelPickerFavoriteState & {
  isFavorite: (model: ModelProfileRef) => boolean;
};

export function useAgentModelFavorites({
  runnerId,
  saveAgentModelFavorites,
}: {
  runnerId: string | null;
  saveAgentModelFavorites: (change: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
}): AgentModelFavoritesState {
  const client = useQueryClient();
  const options = settingsSnapshotQueryOptions();
  const { data, error, refetch, isLoading } = useQuery(options);
  const favorites = useMemo(
    () => data?.agentModelFavorites.filter((model) => model.runnerId === runnerId) ?? null,
    [data, runnerId],
  );
  const {
    mutate,
    variables,
    isPending,
    error: failure,
  } = useMutation({
    mutationKey: AGENT_MODEL_FAVORITES_MUTATION_KEY,
    scope: { id: AGENT_MODEL_FAVORITES_MUTATION_KEY[0] },
    mutationFn: async (change: AgentModelFavoriteEdit) => {
      const baseline = client.getQueryData<SettingsSnapshot>(options.queryKey);
      const agentModelFavorites = await saveAgentModelFavorites(change);
      if (baseline === client.getQueryData(options.queryKey)) {
        client.setQueriesData<SettingsSnapshot>({ queryKey: options.queryKey }, (current) =>
          current ? { ...current, agentModelFavorites } : current,
        );
      } else await client.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const isFavorite = useCallback(
    (model: ModelProfileRef) =>
      favorites?.some((row) => modelProfileKey(row) === modelProfileKey(model)) ?? false,
    [favorites],
  );
  const pending = variables?.target.runnerId === runnerId && isPending;
  const canMutate = Boolean(runnerId && favorites && !error && !pending);
  const toggleFavorite = useCallback(
    (model: ModelProfileRef, saved?: readonly AgentModelFavorite[]) => {
      if (!canMutate || !runnerId) return;
      const existing =
        saved?.find((row) => row.runnerId === runnerId && isFavorite(row)) ??
        favorites?.find((row) => modelProfileKey(row) === modelProfileKey(model));
      const { runtimeKind, runtimeProfileId, providerId, modelId } = model;
      const target = existing ?? {
        runnerId,
        runtimeKind,
        providerId,
        modelId,
        ...(runtimeProfileId && { runtimeProfileId }),
      };
      mutate({ target, favorite: !existing });
    },
    [runnerId, canMutate, isFavorite, favorites, mutate],
  );
  return useMemo(
    () => ({
      favorites,
      isFavorite,
      toggleFavorite,
      isLoading,
      canMutate,
      isMutationPending: pending,
      readError: error ? errorMessage(error) : null,
      mutationError:
        failure && variables?.target.runnerId === runnerId ? errorMessage(failure) : null,
      retryRead: () => {
        void refetch();
      },
      retryMutation: () => {
        if (canMutate && variables?.target.runnerId === runnerId) mutate(variables);
      },
    }),
    [
      canMutate,
      error,
      failure,
      favorites,
      isFavorite,
      isLoading,
      mutate,
      pending,
      refetch,
      runnerId,
      toggleFavorite,
      variables,
    ],
  );
}
