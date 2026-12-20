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
export function useOpenInTools({ enabled = true }: { enabled?: boolean } = {}) {
  const query = useQuery({ ...openInToolsQueryOptions(), enabled });
  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refresh = useCallback(async (): Promise<void> => {
    setIsRefreshing(true);
    try {
      await refreshOpenInToolsFromQuery(queryClient);
    } catch (error) {
      toast.error("Failed to refresh supported apps", { description: errorMessage(error) });
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient]);
  return { query, isRefreshing, refresh };
}
