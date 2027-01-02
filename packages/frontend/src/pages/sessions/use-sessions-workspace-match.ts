import type { WorkspaceRecord } from "@openducktor/contracts";
import { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  buildSessionsPageHref,
  parseSessionsPageKind,
  SESSIONS_PATH,
  SESSIONS_QUERY_KEYS,
  type SessionsPageKind,
} from "@/features/session-navigation/sessions-route";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSessionWorkspaceChoices } from "@openducktor/frontend-core/workspaces/use-no-project";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspaceState } from "@/state/app-state-provider";
import { keptSessionViewAddress, type SessionView } from "./session-view-resolution";

export type SessionsWorkspaceMatch =
  | { kind: "ready" }
  /** No workspace is active, and the address opens none. */
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "failed"; message: string; retry: (() => void) | null };

/** A workspace without a task board has no task sessions. */
const shownKindOf = (workspaceId: string, kind: SessionsPageKind | null) =>
  kind === "task" && !hasTaskBoard({ workspaceId }) ? "workspace" : kind;

/**
 * Selects No project from an address that names it before its first use. Without an open workspace,
 * the address can name no other one. In the other cases, the host gives the active workspace.
 */
function useNoProjectAddress(workspaceId: string | null, isOpen: boolean, isActive: boolean) {
  const { workspaces, activeWorkspace, selectWorkspace } = useWorkspaceState();
  const opensNoProject = activeWorkspace === null && workspaces.length === 0 && isOpen;
  const selected = isActive && opensNoProject ? workspaceId : null;
  useEffect(() => {
    // Selection reports host failures.
    if (selected !== null) void selectWorkspace(selected).catch(() => {});
  }, [selectWorkspace, selected]);
  return opensNoProject;
}

/** The address names a closed or an unknown workspace. */
const unopenedMatch = (
  workspaceId: string,
  closedWorkspaces: readonly WorkspaceRecord[],
): SessionsWorkspaceMatch => {
  const closed = closedWorkspaces.find((entry) => entry.workspaceId === workspaceId);
  return {
    kind: "failed",
    message: closed
      ? `${closed.workspaceName} is closed. Reopen it to see its sessions.`
      : "The requested workspace is not open in OpenDucktor.",
    retry: null,
  };
};

type SwitchAttempt = { locationKey: string; retry: number };

/**
 * Keep the workspace named in the Sessions address and the active workspace in step.
 *
 * A new address that names another workspace opens that workspace. When the active workspace
 * changes for another reason, for example from the workspace rail, the address goes to the
 * kept address of that workspace and content kind. Without one, the address names the workspace
 * without a selection. This also applies while the address still waits for its own workspace.
 * Content renders only when both agree.
 */
export function useSessionsWorkspaceMatch(
  keptViews: readonly SessionView[],
  isActive = true,
): SessionsWorkspaceMatch {
  const { workspaces, closedWorkspaces, activeWorkspace, selectWorkspace } = useWorkspaceState();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const requestedWorkspaceId = params.get(SESSIONS_QUERY_KEYS.workspace);
  const kind = parseSessionsPageKind(params.get(SESSIONS_QUERY_KEYS.kind));
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const choices = useSessionWorkspaceChoices(workspaces);
  const isOpen = choices.some((workspace) => workspace.workspaceId === requestedWorkspaceId);
  const opensNoProject = useNoProjectAddress(requestedWorkspaceId, isOpen, isActive);
  // The active workspace when the address first named another one, and whether they matched.
  const originRef = useRef<{ locationKey: string; activeWorkspaceId: string } | null>(null);
  const matchedLocationKeyRef = useRef<string | null>(null);
  const attemptRef = useRef<SwitchAttempt | null>(null);
  // The active workspace when this hook started a switch that did not apply or fail yet.
  const switchOriginRef = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState<{ locationKey: string; message: string } | null>(null);
  const [interruptedAttempt, setInterruptedAttempt] = useState<SwitchAttempt | null>(null);
  if (!isActive && failure !== null) setFailure(null);
  if (!isActive && interruptedAttempt !== null) setInterruptedAttempt(null);

  /** Goes to the kept address of the active workspace, or to its sessions without a selection. */
  const openActiveWorkspace = useEffectEvent((workspaceId: string) => {
    const nextKind = shownKindOf(workspaceId, kind);
    const kept = nextKind && keptSessionViewAddress(keptViews, workspaceId, nextKind);
    navigate(
      kept
        ? { pathname: SESSIONS_PATH, search: kept.search }
        : buildSessionsPageHref(workspaceId, nextKind),
      { replace: true, state: kept?.state },
    );
  });

  useEffect(() => {
    if (!isActive) {
      originRef.current = null;
      matchedLocationKeyRef.current = null;
      switchOriginRef.current = null;
      attemptRef.current = null;
      return;
    }
    if (activeWorkspaceId === null) return;
    // The switch applied, or another workspace action replaced it.
    if (switchOriginRef.current !== activeWorkspaceId) switchOriginRef.current = null;
    if (requestedWorkspaceId === null) {
      // An address without a workspace refers to the active one.
      const next = new URLSearchParams(location.search);
      next.set(SESSIONS_QUERY_KEYS.workspace, activeWorkspaceId);
      navigate(
        { pathname: location.pathname, search: `?${next.toString()}`, hash: location.hash },
        { replace: true, state: location.state },
      );
      return;
    }
    if (requestedWorkspaceId === activeWorkspaceId) {
      matchedLocationKeyRef.current = location.key;
      if (switchOriginRef.current === null) return;
      // An address of the active workspace, also after Back, replaces a pending switch. The stale
      // attempt is no longer current, so a return to its address starts a new switch.
      switchOriginRef.current = null;
      attemptRef.current = { locationKey: location.key, retry };
      startTransition(() => {
        // Selection reports host failures.
        void selectWorkspace(activeWorkspaceId).catch(() => {});
      });
      return;
    }
    if (originRef.current?.locationKey !== location.key) {
      originRef.current = { locationKey: location.key, activeWorkspaceId };
    }
    if (
      matchedLocationKeyRef.current === location.key ||
      originRef.current.activeWorkspaceId !== activeWorkspaceId
    ) {
      openActiveWorkspace(activeWorkspaceId);
      return;
    }
    if (!isOpen) return;
    const previous = attemptRef.current;
    if (previous?.locationKey === location.key && previous.retry === retry) return;
    const attempt = { locationKey: location.key, retry };
    attemptRef.current = attempt;
    switchOriginRef.current = activeWorkspaceId;
    let queued = false;
    // The switch state renders after the kept view of the address paints.
    startTransition(() => {
      selectWorkspace(requestedWorkspaceId, () => {
        queued = true;
      }).then(
        () => {
          if (queued || attemptRef.current !== attempt) return;
          // The queued workspace can commit after this promise resolves.
          switchOriginRef.current = null;
          setInterruptedAttempt(attempt);
        },
        (cause: unknown) => {
          if (attemptRef.current !== attempt) return;
          switchOriginRef.current = null;
          setFailure({ locationKey: attempt.locationKey, message: errorMessage(cause) });
        },
      );
    });
  }, [
    activeWorkspaceId,
    isActive,
    isOpen,
    kind,
    location.hash,
    location.key,
    location.pathname,
    location.search,
    location.state,
    navigate,
    requestedWorkspaceId,
    retry,
    selectWorkspace,
  ]);

  if (!isActive || isSessionsWorkspaceReady(requestedWorkspaceId, activeWorkspaceId))
    return { kind: "ready" };
  if (activeWorkspaceId === null) return { kind: opensNoProject ? "pending" : "none" };
  if (requestedWorkspaceId === null) return { kind: "pending" };
  if (!isOpen) return unopenedMatch(requestedWorkspaceId, closedWorkspaces);
  const retrySwitch = (): void => {
    setFailure(null);
    setInterruptedAttempt(null);
    setRetry((value) => value + 1);
  };
  if (failure?.locationKey === location.key) {
    return { kind: "failed", message: failure.message, retry: retrySwitch };
  }
  // Another workspace action can replace this switch before it applies.
  if (interruptedAttempt?.locationKey === location.key && interruptedAttempt.retry === retry) {
    return {
      kind: "failed",
      message: "Another workspace action interrupted opening this workspace.",
      retry: retrySwitch,
    };
  }
  return { kind: "pending" };
}

/** Content renders only when the address names the active workspace. */
export const isSessionsWorkspaceReady = (
  requestedWorkspaceId: string | null,
  activeWorkspaceId: string | null,
): boolean => requestedWorkspaceId !== null && requestedWorkspaceId === activeWorkspaceId;
