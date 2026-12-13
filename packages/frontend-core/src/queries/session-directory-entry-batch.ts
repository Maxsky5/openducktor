import {
  REMOTE_SIDE_CHATS_CAPABILITY,
  SESSION_DIRECTORY_MAX_LIMIT,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { connectionHost, connectionOf } from "../connection/client-connection";

export const sideChatDirectoryInput = (queryClient: QueryClient) =>
  connectionOf(queryClient).host.hasCapability?.(REMOTE_SIDE_CHATS_CAPABILITY) === false
    ? {}
    : { includeSideChats: true };

type PendingEntryLoad = {
  sessionId: string;
  resolve: (entry: SessionDirectoryEntry | null) => void;
  reject: (cause: unknown) => void;
};

// The entry reads that start in one task of one connection and workspace go in one host request,
// so a transcript with many chips reads the directory once.
const pendingEntryLoads = new WeakMap<QueryClient, Map<string, PendingEntryLoad[]>>();

/**
 * Reads the directory entry of one session ID, or null when the session no longer exists. Reads
 * that start together share one host request.
 */
export const loadSessionDirectoryEntry = (
  queryClient: QueryClient,
  workspaceId: string,
  sessionId: string,
): Promise<SessionDirectoryEntry | null> =>
  new Promise((resolve, reject) => {
    let byWorkspace = pendingEntryLoads.get(queryClient);
    if (!byWorkspace) {
      byWorkspace = new Map();
      pendingEntryLoads.set(queryClient, byWorkspace);
    }
    const pending = byWorkspace.get(workspaceId);
    if (pending) {
      pending.push({ sessionId, resolve, reject });
      return;
    }
    const loads: PendingEntryLoad[] = [{ sessionId, resolve, reject }];
    byWorkspace.set(workspaceId, loads);
    setTimeout(() => {
      byWorkspace.delete(workspaceId);
      void readEntries(queryClient, workspaceId, loads);
    }, 0);
  });

const readEntries = (
  queryClient: QueryClient,
  workspaceId: string,
  loads: readonly PendingEntryLoad[],
): Promise<void[]> => {
  const sessionIds = [...new Set(loads.map(({ sessionId }) => sessionId))];
  const chunks: string[][] = [];
  for (let start = 0; start < sessionIds.length; start += SESSION_DIRECTORY_MAX_LIMIT) {
    chunks.push(sessionIds.slice(start, start + SESSION_DIRECTORY_MAX_LIMIT));
  }
  return Promise.all(
    chunks.map(async (chunk) => {
      const inChunk = new Set(chunk);
      const chunkLoads = loads.filter(({ sessionId }) => inChunk.has(sessionId));
      try {
        const result = await connectionHost(queryClient).sessionDirectoryList({
          workspaceId,
          ...sideChatDirectoryInput(queryClient),
          sessionIds: chunk,
          includeArchived: true,
          order: "recent",
          limit: SESSION_DIRECTORY_MAX_LIMIT,
        });
        const entries = new Map(result.entries.map((entry) => [entry.sessionId, entry]));
        for (const load of chunkLoads) {
          const matched = result.matches?.[load.sessionId];
          load.resolve((matched === undefined ? undefined : entries.get(matched)) ?? null);
        }
      } catch (cause) {
        for (const load of chunkLoads) load.reject(cause);
      }
    }),
  );
};
