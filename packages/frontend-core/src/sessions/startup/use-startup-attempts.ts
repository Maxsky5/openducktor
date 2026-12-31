import { sameItems } from "../../lib/same-items";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { pendingFirstMessageOf } from "./first-message-outcome";
import type { StartupAttempt } from "./startup-attempt-store";
import {
  findDraftStartupAttempt,
  findWorkspaceSessionStartupAttempt,
  isExpiredNotification,
  matchesStartupScope,
  savedWorkspaceRecordOf,
  startupIsPending,
  type StartupScopeMatcher,
} from "./startup-navigation";
export type { StartupAttempt } from "./startup-attempt-store";

const EMPTY_ATTEMPTS: readonly StartupAttempt[] = [];

/** Whether the start shows as a toast: it runs in the background, and its toast is not closed. */
export const showsStartupToast = (attempt: StartupAttempt): boolean =>
  attempt.presentation === "notification" && !attempt.toastHidden;

const visibleStartupAttempts = (
  attempts: readonly StartupAttempt[],
  now: number,
): readonly StartupAttempt[] =>
  attempts.some((attempt) => isExpiredNotification(attempt, now))
    ? attempts.filter((attempt) => !isExpiredNotification(attempt, now))
    : attempts;

export const useStartupAttempts = (): readonly StartupAttempt[] => {
  const { startupAttempts } = useClientConnection();
  const attempts = useSyncExternalStore(
    startupAttempts.subscribe,
    startupAttempts.getSnapshot,
    startupAttempts.getSnapshot,
  );
  useEffect(() => {
    const deadlines = attempts.flatMap((attempt) =>
      attempt.presentation === "notification" &&
      attempt.status.phase === "ready" &&
      attempt.status.successExpiresAt !== undefined
        ? [attempt.status.successExpiresAt]
        : [],
    );
    if (deadlines.length === 0) return;
    const timer = setTimeout(
      () => startupAttempts.expireSuccess(),
      Math.max(0, Math.min(...deadlines) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [attempts, startupAttempts]);
  // A native app can suspend timers. Expiry is absolute, including its hidden time.
  return visibleStartupAttempts(attempts, Date.now());
};

export const useStartupAttemptsSelector = <Selected>(
  select: (attempts: readonly StartupAttempt[]) => Selected,
): Selected => {
  const { startupAttempts } = useClientConnection();
  const readSnapshot = useCallback(
    () => select(startupAttempts.getSnapshot()),
    [select, startupAttempts],
  );
  return useSyncExternalStore(startupAttempts.subscribe, readSnapshot, readSnapshot);
};

/** Tells if two versions of a start give the session lists the same rows. */
const hasSameNavigation = (left: StartupAttempt, right: StartupAttempt): boolean =>
  left.id === right.id &&
  left.origin === right.origin &&
  left.label === right.label &&
  left.submittedComposer === right.submittedComposer &&
  left.status.phase === right.status.phase &&
  left.ownership.state === right.ownership.state &&
  savedWorkspaceRecordOf(left)?.id === savedWorkspaceRecordOf(right)?.id;

/** Keeps the last list while its starts give the session lists the same rows. */
const createNavigationSelector = () => {
  let current = EMPTY_ATTEMPTS;
  return (attempts: readonly StartupAttempt[]): readonly StartupAttempt[] => {
    const isSame =
      current.length === attempts.length &&
      current.every((attempt, index) => hasSameNavigation(attempt, attempts[index]!));
    if (!isSame) current = attempts;
    return current;
  };
};

/** The starts for the session lists. A start reports many steps that no list shows. */
export const useStartupNavigationAttempts = (): readonly StartupAttempt[] => {
  const [select] = useState(createNavigationSelector);
  return useStartupAttemptsSelector(select);
};

export const useStartupAttempt = (id: string | null | undefined): StartupAttempt | null => {
  const { startupAttempts } = useClientConnection();
  const readSnapshot = useCallback(() => {
    if (!id) return null;
    const attempt = startupAttempts.getAttempt(id);
    return attempt && !isExpiredNotification(attempt, Date.now()) ? attempt : null;
  }, [id, startupAttempts]);
  return useSyncExternalStore(startupAttempts.subscribe, readSnapshot, readSnapshot);
};

export const useDraftStartupAttempt = (draftId: string | null | undefined): StartupAttempt | null =>
  useStartupAttemptsSelector(
    useCallback(
      (attempts) => (draftId ? findDraftStartupAttempt(attempts, draftId) : null),
      [draftId],
    ),
  );

export const useWorkspaceSessionStartupField = <Selected>(
  workspaceId: string,
  sessionId: string | null | undefined,
  select: (attempt: StartupAttempt | null) => Selected,
): Selected =>
  useStartupAttemptsSelector(
    useCallback(
      (attempts) =>
        select(
          sessionId ? findWorkspaceSessionStartupAttempt(attempts, workspaceId, sessionId) : null,
        ),
      [select, sessionId, workspaceId],
    ),
  );

const selectHasAttempt = (attempt: StartupAttempt | null): boolean => attempt !== null;
const selectIsPending = (attempt: StartupAttempt | null): boolean =>
  attempt !== null && startupIsPending(attempt);
const selectLabel = (attempt: StartupAttempt | null): string | null => attempt?.label ?? null;

/** Changes only when the start of the draft begins or ends, not for each step of it. */
export const useDraftStartupPending = (draftId: string | null): boolean =>
  useStartupAttemptsSelector(
    useCallback(
      (attempts) => draftId !== null && selectIsPending(findDraftStartupAttempt(attempts, draftId)),
      [draftId],
    ),
  );

export const useWorkspaceSessionHasStartupAttempt = (
  workspaceId: string,
  sessionId: string | null | undefined,
): boolean => useWorkspaceSessionStartupField(workspaceId, sessionId, selectHasAttempt);

export const useWorkspaceSessionStartupPending = (
  workspaceId: string,
  sessionId: string | null | undefined,
): boolean => useWorkspaceSessionStartupField(workspaceId, sessionId, selectIsPending);

export const useWorkspaceSessionStartupTitle = (
  workspaceId: string,
  sessionId: string | null | undefined,
): string | null => useWorkspaceSessionStartupField(workspaceId, sessionId, selectLabel);

export const useWorkspaceSessionPendingFirstMessage = (
  workspaceId: string,
  sessionId: string | null | undefined,
): AgentChatComposerDraft | null =>
  useWorkspaceSessionStartupField(workspaceId, sessionId, pendingFirstMessageOf);

/** The matcher of `scope`, which changes only with its values. */
const useScopeMatcher = (scope: StartupScopeMatcher | null): StartupScopeMatcher | null => {
  const kind = scope?.kind;
  const workspaceId = scope?.workspaceId;
  const taskId = scope?.kind === "task" ? scope.taskId : undefined;
  const role = scope?.kind === "task" ? scope.role : null;
  const sessionId = scope?.kind === "workspace" ? scope.sessionId : undefined;
  const draftId = scope?.kind === "workspace" ? scope.draftId : undefined;
  return useMemo(() => {
    if (!kind) return null;
    const matcher: StartupScopeMatcher =
      kind === "task" ? { kind, taskId, role } : { kind, sessionId, draftId };
    if (workspaceId !== undefined) matcher.workspaceId = workspaceId;
    return matcher;
  }, [draftId, kind, role, sessionId, taskId, workspaceId]);
};

/** Subscribes only to inline startup attempts matching `scope` while `active` is true. */
export const useInlineStartupAttempts = (
  scope: StartupScopeMatcher,
  active: boolean,
): readonly StartupAttempt[] => {
  const { startupAttempts } = useClientConnection();
  const cachedRef = useRef<readonly StartupAttempt[]>(EMPTY_ATTEMPTS);
  const matcher = useScopeMatcher(scope);

  const readSnapshot = useCallback((): readonly StartupAttempt[] => {
    if (!active || !matcher) {
      cachedRef.current = EMPTY_ATTEMPTS;
      return EMPTY_ATTEMPTS;
    }
    const next = startupAttempts
      .getSnapshot()
      .filter(
        (attempt) => attempt.presentation === "inline" && matchesStartupScope(attempt, matcher),
      );
    if (next.length === 0) {
      cachedRef.current = EMPTY_ATTEMPTS;
      return EMPTY_ATTEMPTS;
    }
    if (sameItems(cachedRef.current, next)) {
      return cachedRef.current;
    }
    cachedRef.current = next;
    return next;
  }, [active, matcher, startupAttempts]);

  return useSyncExternalStore(startupAttempts.subscribe, readSnapshot, readSnapshot);
};

export type InlineStartupLeaseTarget =
  | { attemptId: string | null | undefined }
  | { scope: StartupScopeMatcher };

/**
 * Holds store-owned inline startup leases for one attempt ID or every inline attempt matching
 * `scope` while `active` is true, optionally pulling background notifications back inline.
 */
export function useInlineStartupLease(
  target: InlineStartupLeaseTarget,
  active: boolean,
  options?: {
    returnFromNotification?: boolean;
    suppressBackground?: () => boolean;
  },
): void {
  const { startupAttempts } = useClientConnection();
  const suppressBackgroundRef = useRef(options?.suppressBackground);
  useLayoutEffect(() => {
    suppressBackgroundRef.current = options?.suppressBackground;
  }, [options?.suppressBackground]);

  const matcher = useScopeMatcher("scope" in target ? target.scope : null);
  const attemptId = "scope" in target ? null : (target.attemptId ?? null);
  const returnFromNotification = options?.returnFromNotification ?? false;

  useEffect(() => {
    if (!active) return;
    if (!matcher) {
      if (!attemptId) return;
      const release = startupAttempts.attachInlineView(attemptId, { returnFromNotification });
      return () => {
        const suppress = suppressBackgroundRef.current?.() ?? false;
        release(suppress ? { suppressBackground: true } : undefined);
      };
    }
    const leases = new Map<string, ReturnType<typeof startupAttempts.attachInlineView>>();
    let syncing = false;
    const sync = () => {
      if (syncing) return;
      syncing = true;
      try {
        if (returnFromNotification) {
          const toReturn = startupAttempts
            .getSnapshot()
            .filter(
              (attempt) =>
                attempt.presentation === "notification" && matchesStartupScope(attempt, matcher),
            )
            .map((attempt) => attempt.id);
          for (const id of toReturn) {
            startupAttempts.returnToInline(id);
          }
        }
        const activeIds = new Set<string>();
        for (const attempt of startupAttempts.getSnapshot()) {
          if (attempt.presentation === "inline" && matchesStartupScope(attempt, matcher)) {
            activeIds.add(attempt.id);
            if (!leases.has(attempt.id)) {
              leases.set(attempt.id, startupAttempts.attachInlineView(attempt.id));
            }
          }
        }
        for (const [id, release] of leases.entries()) {
          if (!activeIds.has(id)) {
            leases.delete(id);
            release();
          }
        }
      } finally {
        syncing = false;
      }
    };
    sync();
    const unsubscribe = startupAttempts.subscribe(sync);
    return () => {
      unsubscribe();
      const suppress = suppressBackgroundRef.current?.() ?? false;
      for (const release of leases.values()) {
        release(suppress ? { suppressBackground: true } : undefined);
      }
      leases.clear();
    };
  }, [active, attemptId, matcher, returnFromNotification, startupAttempts]);
}
