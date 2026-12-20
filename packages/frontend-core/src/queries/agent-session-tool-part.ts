import type { AgentToolPart, RuntimeProfileId } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import type { AgentOperationsContextValue } from "../types/session-slices";
import {
  type RuntimeSessionHistoryRefInput,
  runtimeSessionHistoryRefQueryOptions,
} from "./agent-session-history";
import { loadSettingsSnapshotFromQuery } from "./workspace";

import type { AgentSessionIdentity } from "../types/agent-orchestrator";

/** The session of a transcript whose tool rows can read full tool parts. */
export type ToolPartSession = RuntimeSessionHistoryRefInput;

/**
 * Merges a tool row's earlier handoff `sourceSession` onto the active transcript session without
 * leaking the active session's named `runtimeProfileId` onto a default-profile handoff segment.
 */
export const resolveToolPartSession = (
  session: ToolPartSession,
  sourceSession?:
    | (AgentSessionIdentity & { runtimeProfileId?: RuntimeProfileId | undefined })
    | undefined,
): ToolPartSession => {
  if (!sourceSession) return session;
  const resolved: ToolPartSession = { ...session, ...sourceSession };
  if (sourceSession.runtimeProfileId === undefined) {
    delete resolved.runtimeProfileId;
  }
  return resolved;
};

/** Query key of one deferred full tool part read. */
export const sessionToolPartQueryKey = (
  session: ToolPartSession,
  { partId, callId }: { partId: string; callId: string },
) =>
  [
    "agent-session-tool-part",
    session.runnerId,
    session.workspaceId,
    session.runtimeKind,
    normalizeWorkingDirectory(session.workingDirectory),
    session.externalSessionId,
    partId,
    callId,
  ] as const;

/** Reads one full tool part of a compact history. The part does not change after it ends. */
export const sessionToolPartQueryOptions = (
  session: ToolPartSession,
  { partId, callId }: { partId: string; callId: string },
  readSessionToolPart: AgentOperationsContextValue["readSessionToolPart"],
  queryClient: QueryClient,
) =>
  queryOptions<AgentToolPart>({
    queryKey: sessionToolPartQueryKey(session, { partId, callId }),
    queryFn: async () => {
      const ref = await queryClient.ensureQueryData(
        runtimeSessionHistoryRefQueryOptions(session, () =>
          loadSettingsSnapshotFromQuery(queryClient),
        ),
      );
      return readSessionToolPart({ ...ref, partId, callId });
    },
    staleTime: Number.POSITIVE_INFINITY,
    // A remote read already waits for a reconnect. The user retries other failures.
    retry: false,
    refetchOnWindowFocus: false,
    // A finished tool part does not change, so a reconnect does not read it again.
    meta: { skipHostRecovery: true },
  });
