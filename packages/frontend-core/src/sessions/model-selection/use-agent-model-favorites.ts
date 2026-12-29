import {
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  type ModelProfileRef,
  modelProfileKey,
  isSameAgentModelFavorite,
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
  const mutationKey = [...AGENT_MODEL_FAVORITES_MUTATION_KEY, runnerId];
  const pending = useMutationState<MutationState<void, Error, AgentModelFavoriteEdit>>({
    filters: { mutationKey, status: "pending" },
  });
  // Project the queued clicks over confirmed settings. A failed edit drops out on its own.
  const favorites = useMemo(() => {
    if (!data) return null;
    const rows = new Map<string, AgentModelFavorite>();
    for (const row of data.agentModelFavorites) {
      if (row.runnerId === runnerId) rows.set(modelProfileKey(row), row);
    }
    for (const { variables } of pending) {
      if (!variables) continue;
      const { target, favorite } = variables;
      const key = modelProfileKey(target);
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
        current && isSameAgentModelFavorite(current.edit.target, edit.target) ? null : current,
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
    (model: ModelProfileRef) =>
      favorites?.some((row) => modelProfileKey(row) === modelProfileKey(model)) ?? false,
    [favorites],
  );
  const canMutate = Boolean(runnerId && favorites && !error);
  const failed =
    failure?.edit.target.runnerId === runnerId &&
    !pending.some(
      ({ variables }) =>
        variables && isSameAgentModelFavorite(failure.edit.target, variables.target),
    )
      ? failure
      : null;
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
