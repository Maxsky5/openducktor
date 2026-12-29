import type { AppPlatform, SystemOpenInToolInfo } from "@openducktor/contracts";
import { type QueryClient, queryOptions, skipToken } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

const OPEN_IN_TOOLS_STALE_TIME_MS = 5 * 60 * 1000;
const PLATFORM_STALE_TIME_MS = Number.POSITIVE_INFINITY;

const systemQueryKeys = {
  all: ["system"] as const,
  platform: (runnerId: string | null) => [...systemQueryKeys.all, "platform", runnerId] as const,
  openInTools: (runnerId: string | null) =>
    [...systemQueryKeys.all, "open-in-tools", runnerId] as const,
};

export const platformQueryOptions = (runnerId: string | null) =>
  queryOptions({
    queryKey: systemQueryKeys.platform(runnerId),
    queryFn: runnerId
      ? async ({ client }): Promise<AppPlatform> =>
          connectionHost(client).systemGetPlatform(runnerId)
      : skipToken,
    staleTime: PLATFORM_STALE_TIME_MS,
    gcTime: PLATFORM_STALE_TIME_MS,
  });

export const openInToolsQueryOptions = (runnerId: string | null) =>
  queryOptions({
    queryKey: systemQueryKeys.openInTools(runnerId),
    queryFn: runnerId
      ? async ({ client }): Promise<SystemOpenInToolInfo[]> =>
          connectionHost(client).systemListOpenInTools(runnerId)
      : skipToken,
    staleTime: OPEN_IN_TOOLS_STALE_TIME_MS,
  });

export const refreshOpenInToolsFromQuery = async (
  queryClient: QueryClient,
  runnerId: string,
): Promise<SystemOpenInToolInfo[]> => {
  const tools = await connectionHost(queryClient).systemListOpenInTools(runnerId, true);
  queryClient.setQueryData(systemQueryKeys.openInTools(runnerId), tools);
  return tools;
};
