import type { AppPlatform, SystemOpenInToolInfo } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { loadEmbeddedRunnerId } from "./runners";

const OPEN_IN_TOOLS_STALE_TIME_MS = 5 * 60 * 1000;
const PLATFORM_STALE_TIME_MS = Number.POSITIVE_INFINITY;

export const systemQueryKeys = {
  all: ["system"] as const,
  platform: () => [...systemQueryKeys.all, "platform"] as const,
  openInTools: () => [...systemQueryKeys.all, "open-in-tools"] as const,
};

export const platformQueryOptions = () =>
  queryOptions({
    queryKey: systemQueryKeys.platform(),
    queryFn: async ({ client }): Promise<AppPlatform> =>
      connectionHost(client).systemGetPlatform(await loadEmbeddedRunnerId(client)),
    staleTime: PLATFORM_STALE_TIME_MS,
    gcTime: PLATFORM_STALE_TIME_MS,
  });

export const openInToolsQueryOptions = () =>
  queryOptions({
    queryKey: systemQueryKeys.openInTools(),
    queryFn: async ({ client }): Promise<SystemOpenInToolInfo[]> =>
      connectionHost(client).systemListOpenInTools(await loadEmbeddedRunnerId(client)),
    staleTime: OPEN_IN_TOOLS_STALE_TIME_MS,
  });

export const refreshOpenInToolsFromQuery = async (
  queryClient: QueryClient,
): Promise<SystemOpenInToolInfo[]> => {
  const runnerId = await loadEmbeddedRunnerId(queryClient);
  const tools = await connectionHost(queryClient).systemListOpenInTools(runnerId, true);
  queryClient.setQueryData(systemQueryKeys.openInTools(), tools);
  return tools;
};
