import type { RuntimeKind } from "@openducktor/contracts";
import { useEffect, useEffectEvent, useRef } from "react";
import { useIsRuntimeReady } from "../../../lib/use-runtime-readiness";
import {
  type SessionReadModelLoadStates,
  sessionReadModelForRunner,
} from "../../../types/agent-session-read-model";
import {
  getAgentSessionActivityStateFromSession,
  isAgentSessionActivityActive,
} from "../../../lib/agent-session-activity-state";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { getSessionMessageAt, getSessionMessageCount } from "../support/messages";
import { runOrchestratorSideEffect } from "../support/async-side-effects";
import { needsSessionHistoryRead } from "./session-history-load-policy";
import { hasLoadedSessionHistory } from "../transcript/session-transcript-content";

/**
 * The most recent active sessions, and the most recent read transcripts, that stay current after
 * a live gap. Other sessions read their history when the user opens them.
 */
export const KEPT_RECENT_TRANSCRIPTS = 6;

type KeeperSessionStore = {
  subscribe: (listener: () => void) => () => void;
  listSessionSnapshots: () => readonly AgentSessionState[];
};

export type ActiveSessionHistoryKeeperInput = {
  sessionStore: KeeperSessionStore;
  loadHistory: (identity: AgentSessionIdentity) => Promise<AgentSessionState | null>;
  isRuntimeReady: (runtimeKind: RuntimeKind, runnerId: string) => boolean;
};

const lastActivityTime = (session: AgentSessionState): string => {
  const count = getSessionMessageCount(session);
  return getSessionMessageAt(session, count - 1)?.timestamp ?? session.startedAt;
};

const byRecentActivity = (left: AgentSessionState, right: AgentSessionState): number =>
  lastActivityTime(right).localeCompare(lastActivityTime(left));

const isBoundRoot = (session: AgentSessionState): boolean =>
  session.liveParentExternalSessionId === undefined &&
  session.sessionAssociation.kind !== "unbound";

/** A root session that works or waits for input. */
export const isActiveRootSession = (session: AgentSessionState): boolean =>
  isBoundRoot(session) &&
  isAgentSessionActivityActive(getAgentSessionActivityStateFromSession(session));

/** The root sessions that work or wait for input, the most recent activity first. */
export const listActiveRootSessions = (
  sessions: readonly AgentSessionState[],
): AgentSessionState[] => sessions.filter(isActiveRootSession).sort(byRecentActivity);

/**
 * The next session whose transcript needs a history read, or null. The most recent active
 * sessions come first: they work or wait for input. Then come stale transcripts among the most
 * recent read ones, as after a live gap. A failed read waits for the user, who opens the session or
 * selects Retry.
 */
export const pickNextKeptHistory = (
  sessions: readonly AgentSessionState[],
  isRuntimeReady: ActiveSessionHistoryKeeperInput["isRuntimeReady"],
  attempted: ReadonlySet<string> = new Set(),
): AgentSessionState | null => {
  const needsRead = (session: AgentSessionState): boolean =>
    needsSessionHistoryRead(session) &&
    !attempted.has(agentSessionIdentityKey(session)) &&
    isRuntimeReady(session.runtimeKind, session.runnerId);
  const active = listActiveRootSessions(sessions).slice(0, KEPT_RECENT_TRANSCRIPTS).find(needsRead);
  if (active) return active;
  const recent = sessions
    .filter((session) => isBoundRoot(session) && hasLoadedSessionHistory(session))
    .sort(byRecentActivity)
    .slice(0, KEPT_RECENT_TRANSCRIPTS);
  return (
    recent.find((session) => session.historyLoadState === "stale" && needsRead(session)) ?? null
  );
};

/**
 * Keeps the transcripts of active and recent sessions of one workspace current, so a chat opens
 * on its latest messages. It reads one history at a time and reads again when the store changes,
 * as when a session starts to work or a live gap makes transcripts stale.
 */
export const startActiveSessionHistoryKeeper = ({
  sessionStore,
  loadHistory,
  isRuntimeReady,
}: ActiveSessionHistoryKeeperInput) => {
  let stopped = false;
  let reading = false;
  // A session reads once until its history loads. A read that ends without it, as when the
  // workspace changes, waits for the next load and gap instead of a loop of reads.
  const attempted = new Set<string>();
  const readNext = (): void => {
    if (stopped || reading) return;
    const sessions = sessionStore.listSessionSnapshots();
    for (const session of sessions) {
      if (session.historyLoadState === "loaded") attempted.delete(agentSessionIdentityKey(session));
    }
    const session = pickNextKeptHistory(sessions, isRuntimeReady, attempted);
    if (!session) return;
    reading = true;
    attempted.add(agentSessionIdentityKey(session));
    const identity = toAgentSessionIdentity(session);
    const done = (): void => {
      reading = false;
      readNext();
    };
    const read = loadHistory(identity);
    void read.then(done, done);
    // The loader also records a failure on the session, which its view shows with Retry.
    runOrchestratorSideEffect("kept-session-history-load", read, { tags: identity });
  };
  const unsubscribe = sessionStore.subscribe(readNext);
  readNext();
  const stop = () => {
    stopped = true;
    unsubscribe();
  };
  return { readNext, stop };
};

/**
 * The history keeper waits for the live snapshot and runtime of each session's runner.
 */
export const useActiveSessionHistoryKeeper = ({
  sessionStore,
  loadHistory,
  readModel,
}: {
  sessionStore: KeeperSessionStore | null;
  loadHistory: ((identity: AgentSessionIdentity) => Promise<AgentSessionState | null>) | null;
  readModel: SessionReadModelLoadStates | null;
}): void => {
  const isRuntimeReady = useIsRuntimeReady();
  const ready = readModel?.sessionReadModelLoadState.kind === "ready";
  const canRead = useEffectEvent(
    (kind: RuntimeKind, runnerId: string) =>
      ready &&
      sessionReadModelForRunner(readModel, runnerId).kind === "ready" &&
      isRuntimeReady(kind, runnerId),
  );
  const readNextRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!sessionStore || !loadHistory) return;
    const keeper = startActiveSessionHistoryKeeper({
      sessionStore,
      loadHistory,
      isRuntimeReady: (kind, runnerId) => canRead(kind, runnerId),
    });
    readNextRef.current = keeper.readNext;
    return () => {
      readNextRef.current = null;
      keeper.stop();
    };
  }, [loadHistory, sessionStore]);

  // A runner can become ready without a session change. Keep the current read and attempts.
  useEffect(() => {
    if (ready) readNextRef.current?.();
  }, [ready, readModel?.runnerLoadStates, isRuntimeReady]);
};
