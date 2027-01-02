import type { RuntimeProfileEntry } from "@openducktor/contracts";
import { type Context, createContext, use, useCallback, useMemo } from "react";
import { runtimeProfilesOfSnapshot } from "../lib/runtime-profile-labels";
import { sessionReadModelForRunner } from "../types/agent-session-read-model";
import type {
  AgentOperationsContextValue,
  AgentSessionHistoryLoadContextValue,
  AgentSessionReadModelStateContextValue,
  RunnerRuntimeStatus,
  HostRuntimeStatusContextValue,
} from "../types/session-slices";
import type { SessionHistoryPagingOptions } from "./agent-orchestrator/history/session-history-loader";
import type { AgentMessageQueuesStore } from "./agent-message-queues-store";
import type { AgentSessionsStore } from "./agent-sessions-store";

export const HostRuntimeStatusContext = createContext<HostRuntimeStatusContextValue | null>(null);
export const AgentSessionsContext = createContext<AgentSessionsStore | null>(null);
export const AgentMessageQueuesContext = createContext<AgentMessageQueuesStore | null>(null);
export const AgentOperationsContext = createContext<AgentOperationsContextValue | null>(null);
export const AgentSessionHistoryLoadContext =
  createContext<AgentSessionHistoryLoadContextValue | null>(null);
export const AgentSessionReadModelStateContext =
  createContext<AgentSessionReadModelStateContextValue | null>(null);
export const AgentSessionHistoryPagingContext = createContext<SessionHistoryPagingOptions | null>(
  null,
);

const useSessionContext = <T>(context: Context<T | null>, name: string): T => {
  const value = use(context);
  if (!value) {
    throw new Error(`${name} must be used inside the session state providers.`);
  }
  return value;
};

const EMPTY_HOST_RUNTIME_PROFILES: readonly RuntimeProfileEntry[] = [];

export const useHostRuntimeStatusDirectory = () =>
  useSessionContext(HostRuntimeStatusContext, "useHostRuntimeStatusDirectory");

export const useOptionalHostRuntimeStatusDirectory = () => use(HostRuntimeStatusContext);

export const useHostRuntimeStatusContext = (runnerId?: string | null): RunnerRuntimeStatus => {
  const status = useHostRuntimeStatusDirectory();
  return runnerId ? status.forRunner(runnerId) : status;
};

export const useOptionalHostRuntimeStatus = (runnerId?: string | null) => {
  const current = use(HostRuntimeStatusContext);
  return runnerId && current ? current.forRunner(runnerId) : current;
};

/** Returns the host runtime profiles from context, or an empty list when outside the provider. */
export const useHostRuntimeProfiles = (
  /** The runner that owns the profiles. Without one, the context gives the selected runner. */
  runnerId: string | null | undefined,
): readonly RuntimeProfileEntry[] => {
  const status = useOptionalHostRuntimeStatus(runnerId);
  return useMemo(() => {
    if (!status) return EMPTY_HOST_RUNTIME_PROFILES;
    if (status.profilesById) return Object.values(status.profilesById);
    return runtimeProfilesOfSnapshot(status.snapshot);
  }, [status]);
};

export const useAgentSessionsContext = (): AgentSessionsStore =>
  useSessionContext(AgentSessionsContext, "useAgentSessions");

export const useAgentMessageQueuesContext = (): AgentMessageQueuesStore =>
  useSessionContext(AgentMessageQueuesContext, "useAgentMessageQueue");

export const useAgentOperationsContext = (): AgentOperationsContextValue =>
  useSessionContext(AgentOperationsContext, "useAgentOperations");

export const useAgentSessionHistoryLoadContext = (): AgentSessionHistoryLoadContextValue =>
  useSessionContext(AgentSessionHistoryLoadContext, "useAgentSessionHistoryLoadContext");

export const useAgentSessionReadModelStateContext = (runnerId?: string | null) => {
  const model = useSessionContext(
    AgentSessionReadModelStateContext,
    "useAgentSessionReadModelState",
  );
  const { reloadSessionReadModel } = model;
  const reload = useCallback(
    () => reloadSessionReadModel(runnerId ?? undefined),
    [reloadSessionReadModel, runnerId],
  );
  return useMemo(
    () => ({
      ...model,
      sessionReadModelLoadState: sessionReadModelForRunner(model, runnerId),
      reloadSessionReadModel: reload,
    }),
    [model, runnerId, reload],
  );
};
