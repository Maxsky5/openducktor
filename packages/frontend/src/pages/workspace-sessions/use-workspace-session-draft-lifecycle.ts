import type { WorkspaceSession } from "@openducktor/contracts";
import { workspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type SetURLSearchParams, useNavigate } from "react-router";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  useDraftViewLease,
  useWorkspaceSessionDraftOptions,
} from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { workspaceSessionIdsQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import {
  releaseSessionDraftTools,
  removeDraftComments,
} from "@openducktor/frontend-core/drafts/session-draft-tools";
import { sessionDraftPanelOwner } from "@/features/session-drafts/end-session-draft";
import {
  andList,
  counted,
  countDraftAnnotations,
} from "@/features/session-drafts/session-draft-losses";
import { sessionPanelLayoutStoreOf } from "@/features/session-panels";
import type { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useSessionViewShown } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { findSavedWorkspaceStartupAttemptForDraft } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import {
  useWorkspaceSessionStartupPending,
  useWorkspaceSessionStartupTitle,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { useSessionListGate } from "@openducktor/frontend-core/queries/session-list-gate";
import { useWorkspaceState } from "@/state/app-state-provider";
import { useWorkspaceSessionNavigation } from "./use-workspace-session-navigation";
import type { HeaderChromeReveal } from "./workspace-session-header";

type HandedOffSession = {
  id: string;
  workspaceId: string;
  /** The saved record, until the session list holds the session. */
  record: WorkspaceSession | null;
  revealed: boolean;
};

/** Tells the user which items a draft lost, because they belong to its earlier place. */
const reportRemovedItems = (
  { feedback }: ClientConnection,
  place: "workspace" | "runner",
  removed: readonly string[],
): void => {
  if (removed.length > 0)
    feedback.show("info", `Removed ${andList.format(removed)} after switching ${place}.`);
};

export function useWorkspaceSessionDraftLifecycle({
  workspaceId,
  locationKey,
  navigationType,
  searchParams,
  setSearchParams,
  isActive,
  sessions,
  mounted,
}: {
  workspaceId: string;
  locationKey: string;
  navigationType: "POP" | "PUSH" | "REPLACE";
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  isActive: boolean;
  sessions: WorkspaceSession[];
  mounted: ReturnType<typeof useMountedRef>;
}) {
  const queryClient = useQueryClient();
  const connection = useClientConnection();
  const draftStore = connection.drafts.newWorkspaceSessions;
  const { workspaces, selectWorkspace } = useWorkspaceState();
  const navigate = useNavigate();
  const isShown = useSessionViewShown();
  const isLive = isActive && isShown;
  const { sessionId, draftId, changingSession, updateNavigation } = useWorkspaceSessionNavigation({
    workspaceId,
    locationKey,
    navigationType,
    searchParams,
    setSearchParams,
    enabled: isLive,
  });
  // The page reads no text of the draft, so typing does not render it.
  const draftOptions = useWorkspaceSessionDraftOptions(workspaceId, draftId);
  const matchingDraftId = draftOptions === null ? null : draftId;
  /** The draft that the page showed last. When it goes away, the user discarded it. */
  const shownDraftIdRef = useRef<string | null>(null);
  const switchingDraftIdRef = useRef<string | null>(null);
  const workspaceIdRef = useRef(workspaceId);
  const currentDraftIdRef = useRef<string | null>(isLive ? draftId : null);
  useLayoutEffect(() => {
    workspaceIdRef.current = workspaceId;
    currentDraftIdRef.current = isLive ? draftId : null;
    if (matchingDraftId !== null) shownDraftIdRef.current = matchingDraftId;
    if (!isLive || matchingDraftId !== null) {
      switchingDraftIdRef.current = null;
    }
  }, [draftId, isLive, matchingDraftId, workspaceId]);

  // A draft address can name a draft whose session exists, such as after a reload during its start.
  const sessionIds = useQuery({
    ...workspaceSessionIdsQueryOptions(workspaceId),
    enabled: isLive && draftId !== null && matchingDraftId === null,
    ...useSessionListGate({ workspaceId }),
  });
  const hasSession = draftId !== null && sessionIds.data?.includes(draftId) === true;
  const fallbackSessionId = sessions[0]?.id ?? null;

  // Leave the address of a draft that is gone: open its session, or another session after a
  // discard. A stale address, such as after a reload on an untouched draft, gets a fresh draft.
  useEffect(() => {
    if (
      !isLive ||
      draftId === null ||
      matchingDraftId !== null ||
      switchingDraftIdRef.current === draftId
    ) {
      return;
    }
    const savedAttempt = findSavedWorkspaceStartupAttemptForDraft(
      connection.startupAttempts.getSnapshot(),
      draftId,
    );
    if (savedAttempt) {
      updateNavigation({ draftId: null, sessionId: savedAttempt.ownership.target.record.id }, true);
      return;
    }
    if (sessionIds.isPending) return;
    if (hasSession) {
      updateNavigation({ draftId: null, sessionId: draftId }, true);
      return;
    }
    if (shownDraftIdRef.current === draftId) {
      updateNavigation({ draftId: null, sessionId: fallbackSessionId }, true);
      return;
    }
    const replacement = draftStore.createDraft(workspaceId);
    updateNavigation({ draftId: replacement.id, sessionId: null }, true);
  }, [
    connection.startupAttempts,
    draftId,
    draftStore,
    fallbackSessionId,
    hasSession,
    isLive,
    matchingDraftId,
    sessionIds.isPending,
    updateNavigation,
    workspaceId,
  ]);

  useDraftViewLease(draftId, isLive);

  /**
   * Closes the tools of the draft in this workspace, then moves the draft to the next one. It
   * rejects when a tool cannot close, and the draft then stays.
   */
  const handleSwitchDraftWorkspace = useCallback(
    async (nextWorkspaceId: string, isBottomPanelOpen: boolean): Promise<void> => {
      if (matchingDraftId === null || nextWorkspaceId === workspaceId) return;
      const owner = { workspaceId, sessionId: matchingDraftId };
      if (!(await releaseSessionDraftTools(connection, owner))) return;
      const nextWorkspace = workspaces.find((entry) => entry.workspaceId === nextWorkspaceId);
      void queryClient.prefetchQuery(repoConfigQueryOptions(nextWorkspaceId));
      const nextCheckout = nextWorkspace ? workspaceCheckoutRef(nextWorkspace) : null;
      if (nextCheckout) {
        void queryClient.prefetchQuery(repoBranchesQueryOptions(nextCheckout));
      }
      await selectWorkspace(
        nextWorkspaceId,
        () => {
          if (
            !mounted.current ||
            workspaceIdRef.current !== workspaceId ||
            currentDraftIdRef.current !== matchingDraftId ||
            !draftStore.getDraft(matchingDraftId)
          ) {
            return;
          }
          switchingDraftIdRef.current = matchingDraftId;
          // The panels remove the annotations of the old owner when they move.
          const removedAnnotationCount = countDraftAnnotations(connection, owner);
          const removedCommentCount = removeDraftComments(connection.drafts.inlineComments, owner);
          const { removedReferenceCount } = draftStore.switchWorkspace(
            matchingDraftId,
            nextWorkspaceId,
          );
          sessionPanelLayoutStoreOf(connection).moveToolTabs(
            sessionDraftPanelOwner(owner),
            sessionDraftPanelOwner({ ...owner, workspaceId: nextWorkspaceId }),
            { isBottomOpen: isBottomPanelOpen },
          );
          reportRemovedItems(connection, "workspace", [
            ...counted(
              removedReferenceCount,
              "1 workspace-specific reference",
              "workspace-specific references",
            ),
            ...counted(removedCommentCount, "1 diff comment", "diff comments"),
            ...counted(removedAnnotationCount, "1 page annotation", "page annotations"),
          ]);
          void navigate(
            buildSessionNavigationHref({
              kind: "workspace_session_draft",
              workspaceId: nextWorkspaceId,
              draftId: matchingDraftId,
            }),
            {
              replace: true,
            },
          );
        },
        { immediate: true },
      ).catch(() => {});
    },
    [
      connection,
      draftStore,
      matchingDraftId,
      mounted,
      navigate,
      queryClient,
      selectWorkspace,
      workspaceId,
      workspaces,
    ],
  );

  /**
   * Closes the tools of the draft on its runner, then runs `apply`, which moves the draft. It
   * rejects when a tool cannot close, and the draft then stays.
   */
  const handleSwitchDraftRunner = useCallback(
    async (apply: () => void, isBottomPanelOpen: boolean): Promise<void> => {
      if (matchingDraftId === null) return;
      const owner = { workspaceId, sessionId: matchingDraftId };
      if (!(await releaseSessionDraftTools(connection, owner))) return;
      if (!draftStore.getDraft(matchingDraftId)) return;
      const annotationCount = countDraftAnnotations(connection, owner);
      const commentCount = removeDraftComments(connection.drafts.inlineComments, owner);
      apply();
      sessionPanelLayoutStoreOf(connection).keepToolTabs(sessionDraftPanelOwner(owner), {
        isBottomOpen: isBottomPanelOpen,
      });
      reportRemovedItems(connection, "runner", [
        ...counted(commentCount, "1 diff comment", "diff comments"),
        ...counted(annotationCount, "1 page annotation", "page annotations"),
      ]);
    },
    [connection, draftStore, matchingDraftId, workspaceId],
  );

  const [handedOffSession, setHandedOffSession] = useState<HandedOffSession | null>(null);
  // After the list holds the session, the list owns its record, also when an archive removes it.
  if (
    handedOffSession?.record &&
    handedOffSession.workspaceId === workspaceId &&
    sessions.some((entry) => entry.id === handedOffSession.id)
  ) {
    setHandedOffSession({ ...handedOffSession, record: null });
  }

  const handleSavedDraftRecord = useCallback(
    (record: WorkspaceSession, savedDraftId: string): void => {
      if (
        mounted.current &&
        workspaceIdRef.current === workspaceId &&
        currentDraftIdRef.current === savedDraftId
      ) {
        switchingDraftIdRef.current = savedDraftId;
        setHandedOffSession({ id: record.id, workspaceId, record, revealed: false });
        updateNavigation({ draftId: null, sessionId: record.id }, true);
      }
    },
    [mounted, updateNavigation, workspaceId],
  );

  return {
    isLive,
    sessionId,
    changingSession,
    draftId,
    updateNavigation,
    matchingDraftId,
    draftOptions,
    handedOffSession,
    setHandedOffSession,
    handleSwitchDraftWorkspace,
    handleSwitchDraftRunner,
    handleSavedDraftRecord,
  };
}

export function useHandedOffSessionState(
  workspaceId: string,
  selectedId: string | null,
  isDraftMode: boolean,
  handedOffSession: HandedOffSession | null,
  setHandedOffSession: Dispatch<SetStateAction<HandedOffSession | null>>,
) {
  const isStartupPending = useWorkspaceSessionStartupPending(workspaceId, selectedId);
  const startupTitleFallback = useWorkspaceSessionStartupTitle(workspaceId, selectedId);
  const isSameHandedOff =
    !isDraftMode &&
    selectedId !== null &&
    handedOffSession?.id === selectedId &&
    handedOffSession.workspaceId === workspaceId;
  const effectiveHandedOff = isSameHandedOff ? handedOffSession : null;
  const handedOffId = effectiveHandedOff?.id ?? null;
  const handedOffRevealed = effectiveHandedOff?.revealed ?? true;

  useEffect(() => {
    if (handedOffId === null || handedOffRevealed || isStartupPending) return;
    const frame = requestAnimationFrame(() => {
      setHandedOffSession((current) =>
        current && current.id === handedOffId ? { ...current, revealed: true } : current,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [handedOffId, handedOffRevealed, isStartupPending, setHandedOffSession]);

  let headerChromeReveal: HeaderChromeReveal = "default";
  if (effectiveHandedOff !== null && (!handedOffRevealed || isStartupPending))
    headerChromeReveal = "deferred";
  else if (effectiveHandedOff !== null) headerChromeReveal = "smooth";

  return {
    headerChromeReveal,
    startupTitleFallback,
  };
}
