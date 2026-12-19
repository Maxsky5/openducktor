import { agentSessionIdentityKey } from "../lib/agent-session-identity";
import type { AgentSessionIdentity, AgentSessionState } from "../types/agent-orchestrator";

export type AgentSessionCollection = ReadonlyMap<string, AgentSessionState>;

export type AgentSessionCollectionUpdater = (
  current: AgentSessionCollection,
) => AgentSessionCollection;

export const emptyAgentSessionCollection = (): AgentSessionCollection => new Map();

export const listAgentSessions = (collection: AgentSessionCollection): AgentSessionState[] =>
  Array.from(collection.values());

const areOutOfOrderEntriesEquivalent = (
  currentEntries: ReturnType<typeof Object.entries>,
  nextEntries: ReturnType<typeof Object.entries>,
  startIndex: number,
): boolean => {
  const nextByKey = new Map(nextEntries);
  for (let index = startIndex; index < currentEntries.length; index += 1) {
    const [key, value] = currentEntries[index]!;
    if (!nextByKey.has(key) || nextByKey.get(key) !== value) {
      return false;
    }
  }
  return true;
};

/**
 * True when both sessions have the same own keys with the same values. The store runs this on each
 * commit for each session, so it compares keys without sorting them.
 */
export const areAgentSessionStatesEquivalent = (
  current: AgentSessionState,
  nextSession: AgentSessionState,
): boolean => {
  if (current === nextSession) {
    return true;
  }
  const currentEntries = Object.entries(current);
  const nextEntries = Object.entries(nextSession);
  if (currentEntries.length !== nextEntries.length) {
    return false;
  }
  for (let index = 0; index < currentEntries.length; index += 1) {
    const currentEntry = currentEntries[index]!;
    const nextEntry = nextEntries[index]!;
    if (currentEntry[0] !== nextEntry[0]) {
      return areOutOfOrderEntriesEquivalent(currentEntries, nextEntries, index);
    }
    if (currentEntry[1] !== nextEntry[1]) {
      return false;
    }
  }
  return true;
};

export const hasAgentSessionStateChanges = (
  current: AgentSessionState,
  nextSession: AgentSessionState,
): boolean => !areAgentSessionStatesEquivalent(current, nextSession);

export const createAgentSessionCollection = (
  sessions: Iterable<AgentSessionState>,
): AgentSessionCollection => {
  let collection = emptyAgentSessionCollection();
  for (const session of sessions) {
    collection = replaceAgentSession(collection, session);
  }
  return collection;
};

export const getAgentSession = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity | null | undefined,
): AgentSessionState | null => {
  if (!identity) {
    return null;
  }
  return collection.get(agentSessionIdentityKey(identity)) ?? null;
};

export const replaceAgentSession = (
  collection: AgentSessionCollection,
  session: AgentSessionState,
): AgentSessionCollection => {
  const key = agentSessionIdentityKey(session);
  const current = collection.get(key);
  if (current === session || (current && areAgentSessionStatesEquivalent(current, session))) {
    return collection;
  }
  const next = new Map(collection);
  next.set(key, session);
  return next;
};

export const replaceAgentSessionByIdentity = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity,
  session: AgentSessionState,
): AgentSessionCollection => {
  const currentKey = agentSessionIdentityKey(identity);
  const nextKey = agentSessionIdentityKey(session);
  const current = collection.get(nextKey);
  if (
    currentKey === nextKey &&
    (current === session || (current && areAgentSessionStatesEquivalent(current, session)))
  ) {
    return collection;
  }

  const next = new Map(collection);
  next.delete(currentKey);
  next.set(nextKey, session);
  return next;
};

export const removeAgentSession = (
  collection: AgentSessionCollection,
  identity: AgentSessionIdentity,
): AgentSessionCollection => {
  const key = agentSessionIdentityKey(identity);
  if (!collection.has(key)) {
    return collection;
  }
  const next = new Map(collection);
  next.delete(key);
  return next;
};
