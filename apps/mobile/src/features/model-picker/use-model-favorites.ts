import type { AgentModelFavoriteEdit } from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  type AgentModelFavoritesState,
  useAgentModelFavorites,
} from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import { useCallback } from "react";

/**
 * The model favorites of the host. Favorites are a host setting, so a star on the phone shows on
 * the desktop too. A change saves at once, as on desktop.
 */
export function useModelFavorites(runnerId: string | null): AgentModelFavoritesState {
  const host = useHostClient();
  const saveAgentModelFavorites = useCallback(
    (edit: AgentModelFavoriteEdit) => host.workspaceUpdateAgentModelFavorites(edit),
    [host],
  );
  return useAgentModelFavorites({ runnerId, saveAgentModelFavorites });
}
