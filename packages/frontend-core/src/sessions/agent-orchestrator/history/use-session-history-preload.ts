import { useCallback, useContext, useLayoutEffect, useRef } from "react";
import { useIsRuntimeReady } from "../../../lib/use-runtime-readiness";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";
import { sessionReadModelForRunner } from "../../../types/agent-session-read-model";
import {
  AgentSessionsContext,
  useAgentSessionHistoryLoadContext,
  useAgentSessionReadModelStateContext,
} from "../../session-contexts";
import { runOrchestratorSideEffect } from "../support/async-side-effects";
import { needsSessionHistoryRead } from "./session-history-load-policy";

/**
 * A function that starts the history read of a session before it opens, such as when the pointer
 * rests on its sidebar entry. The session then shows at once when it opens. It runs the read that
 * an open runs, for a session in the store of the active workspace whose read model and runtime
 * are ready, and whose history needs a read (`needsSessionHistoryRead`). It never retries a failed
 * read. The read only reads history: it does not start or resume a runtime session. One preload
 * runs at a time; a preload that comes while one runs does nothing, so a pass over many entries
 * does not start many reads.
 *
 * The function stays the same, so the entries that call it do not render again.
 */
export const useSessionHistoryPreload = (): ((identity: AgentSessionIdentity) => void) => {
  const store = useContext(AgentSessionsContext);
  const { loadAgentSessionHistory } = useAgentSessionHistoryLoadContext();
  const readModel = useAgentSessionReadModelStateContext();
  const isRuntimeReady = useIsRuntimeReady();
  const latest = {
    store,
    loadAgentSessionHistory,
    readModel,
    isRuntimeReady,
  };
  const latestRef = useRef(latest);
  useLayoutEffect(() => {
    latestRef.current = latest;
  });
  const readsRef = useRef(false);
  return useCallback((identity: AgentSessionIdentity) => {
    const current = latestRef.current;
    if (
      readsRef.current ||
      !current.store ||
      sessionReadModelForRunner(current.readModel, identity.runnerId).kind !== "ready"
    )
      return;
    const session = current.store.getSessionSnapshot(identity);
    if (
      !session ||
      !needsSessionHistoryRead(session) ||
      !current.isRuntimeReady(session.runtimeKind, session.runnerId)
    )
      return;
    readsRef.current = true;
    const read = current.loadAgentSessionHistory(identity).finally(() => {
      readsRef.current = false;
    });
    runOrchestratorSideEffect("session-history-preload", read, { tags: identity });
  }, []);
};
