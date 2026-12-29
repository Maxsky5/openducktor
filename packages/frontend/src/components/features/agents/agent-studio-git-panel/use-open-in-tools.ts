import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  openInToolsQueryOptions,
  refreshOpenInToolsFromQuery,
} from "@openducktor/frontend-core/queries/system";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";

/** The texts of the states of a list of detected apps, which every Open In menu shows. */
export const OPEN_IN_TOOLS_TEXT = {
  loading: "Looking for supported apps…",
  failed: "Supported app discovery failed.",
  empty: "No supported Open In tools were found on this platform.",
} as const;

/** The apps that the host detected, and a refresh that looks for them again. */
export function useOpenInTools({
  runnerId,
  enabled = true,
}: {
  runnerId: string | null;
  enabled?: boolean;
}) {
  const query = useQuery({ ...openInToolsQueryOptions(runnerId), enabled: enabled && !!runnerId });
  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refresh = useCallback(async (): Promise<void> => {
    if (!runnerId) return;
    setIsRefreshing(true);
    try {
      await refreshOpenInToolsFromQuery(queryClient, runnerId);
    } catch (error) {
      toast.error("Failed to refresh supported apps", { description: errorMessage(error) });
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient, runnerId]);
  return { query, isRefreshing, refresh };
}
