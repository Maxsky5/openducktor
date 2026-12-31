import { useClientConnection } from "../../connection/client-connection-react";
import { perConnection } from "../../lib/per-connection";
import { createSessionStartGate } from "../start/session-start-gate";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../lib/errors";
import { useStableAgentSessionIdentity } from "../../lib/use-stable-agent-session-identity";
import { useSessionViewActive } from "../navigation/session-view-context";
import { useAgentSessionsContext } from "../session-contexts";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import {
  hasStartupPreparedHandoff,
  subscribeStartupPreparations,
} from "../startup/startup-prepared-handoff";

// Parent and child tabs can mount together. Their reattachments take the same host task lock.
const taskReattachments = perConnection(() => createSessionStartGate<void>());

export function useTaskReattach({
  identity: target,
  workspaceId,
  taskId,
  role,
}: {
  identity: AgentSessionIdentity | null;
  workspaceId: string | null;
  taskId: string | null;
  role: string | null;
}) {
  const connection = useClientConnection();
  const identity = useStableAgentSessionIdentity(target);
  return useCallback(async () => {
    if (!workspaceId || !identity || !taskId || !role) return;
    await taskReattachments(connection).run(
      JSON.stringify([workspaceId, taskId]),
      async () => {
        await connection.host.client.agentSessionControlResume({
          workspaceId,
          ...identity,
          sessionScope: { kind: "workflow", workspaceId, taskId, role },
          resumeMode: "reattach",
        });
      },
      "queue",
    );
  }, [connection, workspaceId, identity, taskId, role]);
}

type Attempt = {
  key: string;
  enabled: boolean;
  prepare: () => Promise<void>;
  identity: AgentSessionIdentity | null;
  token: object;
  closed: boolean;
  result: { error: string | null } | null;
  /**
   * The failure of the previous attempt for the same session, such as at a new visit. It shows
   * until this attempt settles, so the failure does not hide and come back.
   */
  retriedError: string | null;
};

export function useChatSessionPreparation({
  identity: targetIdentity,
  workspaceId,
  targetKey,
  enabled,
  isActive: isActiveOverride,
  prepare,
}: {
  identity: AgentSessionIdentity | null;
  workspaceId?: string | null;
  targetKey: string;
  enabled: boolean;
  isActive?: boolean;
  prepare: () => Promise<void>;
}): { ready: boolean; error: string | null } {
  const store = useAgentSessionsContext();
  const queryClient = useQueryClient();
  const viewActive = useSessionViewActive();
  const isActive = isActiveOverride === undefined ? viewActive : viewActive && isActiveOverride;
  const identity = useStableAgentSessionIdentity(targetIdentity);
  // Read only the presence, so streamed text does not render the caller again.
  const readPresence = () => store.getSessionSnapshot(identity)?.livePresence ?? "unobserved";
  const presence = useSyncExternalStore(store.subscribe, readPresence, readPresence);
  const readPrepared = () =>
    hasStartupPreparedHandoff(
      queryClient,
      identity && workspaceId ? { ...identity, workspaceId } : null,
    );
  const prepared = useSyncExternalStore(
    (listener) => subscribeStartupPreparations(queryClient, listener),
    readPrepared,
    readPrepared,
  );
  const [storedAttempt, setAttempt] = useState(() =>
    createAttempt({ key: targetKey, enabled, prepare, identity, retriedError: null }),
  );
  const [wasActive, setWasActive] = useState(isActive);
  const pendingPreparation = useRef<{ token: object; promise: Promise<void> } | null>(null);
  if (wasActive !== isActive) setWasActive(isActive);
  const { attempt, changed } = reconcileAttempt(storedAttempt, {
    targetKey,
    enabled,
    prepare,
    identity,
    presence,
    returnedActive: !wasActive && isActive,
  });
  // Reset during render so a new target cannot use the previous target's ready state.
  if (changed) setAttempt(attempt);
  const { token } = attempt;
  useEffect(() => {
    if (!enabled || !identity) return;
    let previous = presence;
    const observe = () => {
      const next = store.getSessionSnapshot(identity)?.livePresence ?? "unobserved";
      if (previous === "present" && next !== "present") {
        const runningToken = pendingPreparation.current?.token ?? null;
        setAttempt((current) => closeAttempt(current, targetKey, prepare, runningToken));
      }
      previous = next;
    };
    // Observe every transition, including an attach and close that React batches together.
    const unsubscribe = store.subscribe(observe);
    observe();
    return unsubscribe;
  }, [enabled, identity, prepare, presence, store, targetKey]);
  const needsPreparation = enabled && isActive && !changed && !prepared && attempt.result === null;
  useEffect(() => {
    if (!needsPreparation) return;
    let active = true;
    const settle = (error: string | null) => {
      // A failure that no view waits for lets the next visit try again. A success always counts, so
      // a session that closes later prepares again.
      if (!active && error !== null) {
        if (pendingPreparation.current?.token === token) pendingPreparation.current = null;
        return;
      }
      setAttempt((current) => {
        if (current.token !== token || current.result !== null) return current;
        return { ...current, result: { error } };
      });
    };
    if (pendingPreparation.current?.token !== token)
      pendingPreparation.current = { token, promise: prepare() };
    void pendingPreparation.current.promise.then(
      () => settle(null),
      (cause: unknown) => settle(errorMessage(cause)),
    );
    return () => {
      active = false;
    };
  }, [needsPreparation, prepare, token]);
  return useMemo(
    () =>
      enabled && prepared
        ? { ready: true, error: null }
        : preparationResult(enabled ? attempt : null, presence),
    [attempt, enabled, presence, prepared],
  );
}

const createAttempt = (
  fields: Pick<Attempt, "key" | "enabled" | "prepare" | "identity" | "retriedError">,
): Attempt => ({ ...fields, token: {}, closed: false, result: null });

function reconcileAttempt(
  storedAttempt: Attempt,
  input: {
    targetKey: string;
    enabled: boolean;
    prepare: () => Promise<void>;
    identity: AgentSessionIdentity | null;
    presence: string;
    returnedActive: boolean;
  },
) {
  const storedResult = preparationResult(storedAttempt, input.presence);
  const returnedToFailedAttempt =
    input.returnedActive &&
    input.enabled &&
    storedAttempt.result !== null &&
    storedResult.error !== null;
  const changed =
    storedAttempt.key !== input.targetKey ||
    storedAttempt.enabled !== input.enabled ||
    storedAttempt.prepare !== input.prepare ||
    returnedToFailedAttempt;
  if (!changed) return { attempt: storedAttempt, changed: false };
  const retriedError =
    storedAttempt.enabled && input.enabled && storedAttempt.identity === input.identity
      ? storedAttempt.result
        ? storedResult.error
        : storedAttempt.retriedError
      : null;
  return {
    attempt: createAttempt({
      key: input.targetKey,
      enabled: input.enabled,
      prepare: input.prepare,
      identity: input.identity,
      retriedError,
    }),
    changed: true,
  };
}

function closeAttempt(
  current: Attempt,
  key: string,
  prepare: () => Promise<void>,
  runningToken: Attempt["token"] | null,
): Attempt {
  if (current.key !== key || current.prepare !== prepare || !current.enabled) return current;
  if (current.result && current.result.error !== null) return current;
  if (current.result === null) {
    // An attempt that has not started yet prepares the closed session when it starts. A startup
    // that already prepared the session, or a hidden view, can keep an attempt from starting.
    return current.token === runningToken ? { ...current, closed: true } : current;
  }
  return createAttempt({
    key,
    enabled: true,
    prepare,
    identity: current.identity,
    retriedError: null,
  });
}

function preparationResult(attempt: Attempt | null, presence: string) {
  const result = attempt?.result;
  let error = result ? result.error : (attempt?.retriedError ?? null);
  if (result && error === null && (attempt?.closed || presence === "absent"))
    error = "The session closed during preparation. Reopen it.";
  return { ready: result != null && error === null, error };
}
