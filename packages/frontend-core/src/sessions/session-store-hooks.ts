import type { AgentMessageQueueSnapshot, AgentSessionLiveRef } from "@openducktor/contracts";
import { useMemo, useRef, useSyncExternalStore } from "react";
import type { AgentSessionVisiblePendingInput } from "./agent-session-visible-pending-input";
import {
  type AgentActivitySessionsSnapshot,
  type AgentSessionPendingInputSummary,
  type AgentSessionSummary,
  observeAgentSessionSummaries,
} from "./agent-session-snapshots";
import {
  useAgentMessageQueuesContext,
  useAgentSessionReadModelStateContext,
  useAgentSessionsContext,
} from "./session-contexts";
import type { AgentSessionIdentity, AgentSessionState } from "../types/agent-orchestrator";

/**
 * One field of the activity snapshot. A chat change gives the snapshot a new object, so a reader
 * of the whole snapshot would render again for each chat change.
 */
const useActivitySnapshotField = <Field extends keyof AgentActivitySessionsSnapshot>(
  field: Field,
): AgentActivitySessionsSnapshot[Field] => {
  const sessionStore = useAgentSessionsContext();
  const read = () => sessionStore.getActivitySnapshot()[field];
  return useSyncExternalStore(sessionStore.subscribe, read, read);
};

/**
 * The task session summaries. A running summary loses its Background style while its live state is
 * unknown.
 */
export const useAgentSessionSummaries = (): AgentSessionSummary[] => {
  const summaries = useActivitySnapshotField("sessions");
  const { sessionReadModelLoadState } = useAgentSessionReadModelStateContext();
  return useMemo(
    () => observeAgentSessionSummaries(sessionReadModelLoadState, summaries),
    [sessionReadModelLoadState, summaries],
  );
};

export const useAgentPendingInputSessions = (): AgentSessionPendingInputSummary[] =>
  useActivitySnapshotField("pendingInputSessions");

export const useAgentSession = (
  identity: AgentSessionIdentity | null,
): AgentSessionState | null => {
  const sessionStore = useAgentSessionsContext();
  return useSyncExternalStore(
    sessionStore.subscribe,
    () => sessionStore.getSessionSnapshot(identity),
    () => sessionStore.getSessionSnapshot(identity),
  );
};

/**
 * A value that `select` derives from one session. The reader renders again only when `isEqual`
 * finds a change, so a reader of a few parts of a session skips its other changes, such as
 * streamed text.
 */
export const useAgentSessionSelector = <Selected>(
  identity: AgentSessionIdentity | null,
  select: (session: AgentSessionState | null) => Selected,
  isEqual: (previous: Selected, next: Selected) => boolean,
): Selected => {
  const sessionStore = useAgentSessionsContext();
  const last = useRef<{ session: AgentSessionState | null; selected: Selected } | null>(null);
  const read = (): Selected => {
    const session = sessionStore.getSessionSnapshot(identity);
    const previous = last.current;
    if (previous?.session === session) return previous.selected;
    const next = select(session);
    const selected = previous && isEqual(previous.selected, next) ? previous.selected : next;
    last.current = { session, selected };
    return selected;
  };
  return useSyncExternalStore(sessionStore.subscribe, read, read);
};

/**
 * One field of a session. Other changes of the session, such as streamed text, do not render the
 * reader again, because the field keeps its identity.
 */
export const useAgentSessionField = <Field extends keyof AgentSessionState>(
  identity: AgentSessionIdentity | null,
  field: Field,
): AgentSessionState[Field] | undefined => {
  const sessionStore = useAgentSessionsContext();
  const read = () => sessionStore.getSessionSnapshot(identity)?.[field];
  return useSyncExternalStore(sessionStore.subscribe, read, read);
};

/** Reads the host message queue of one session, or null when it has nothing to show. */
export const useAgentMessageQueue = (
  ref: AgentSessionLiveRef | null,
): AgentMessageQueueSnapshot | null => {
  const queues = useAgentMessageQueuesContext();
  return useSyncExternalStore(
    queues.subscribe,
    () => queues.getQueue(ref),
    () => queues.getQueue(ref),
  );
};

export const useAgentSessionVisiblePendingInput = (
  identity: AgentSessionIdentity | null,
): AgentSessionVisiblePendingInput => {
  const sessionStore = useAgentSessionsContext();
  return useSyncExternalStore(
    sessionStore.subscribe,
    () => sessionStore.getVisiblePendingInputSnapshot(identity),
    () => sessionStore.getVisiblePendingInputSnapshot(identity),
  );
};
