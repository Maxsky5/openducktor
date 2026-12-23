import type { AgentSessionForkPoint } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  forkTaskSession,
  sessionForkRequestKey,
  useSessionForkRequests,
  useReplyForkSupport,
} from "@openducktor/frontend-core/sessions/session-forks";
import { useQueryClient } from "@tanstack/react-query";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { useNavigation, useRouter } from "expo-router";
import { useFocusEffect } from "expo-router/react-navigation";
import {
  createContext,
  useCallback,
  type PropsWithChildren,
  type ReactElement,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { routes, switchedSessionParams } from "@/navigation/routes";
import { useSessionScreen } from "../session-target";
import { mobileSessionForkDisabledReason } from "./session-fork-model";
import { useVisibleHandoff } from "@/features/session-startup/use-visible-handoff";
import { useStartupAttempt } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { useRepairedStartupHandoff } from "@/features/session-startup/use-repaired-startup-handoff";

/** The Fork action of the completed replies of the open session, as on desktop. */
export type SessionForkActions = {
  /** Why a fork cannot run now, or null when it can. The disabled action reads it. */
  disabledReason: string | null;
  isPending: (point: AgentSessionForkPoint) => boolean;
  onFork: (point: AgentSessionForkPoint) => void;
};

const SessionForkContext = createContext<SessionForkActions | null>(null);

// The parent session reads only the startup of the fork, so a change of the action skips it.
const SessionForkStartupContext = createContext<string | null>(null);

/** The startup attempt of the fork that runs in the open session, or null. */
export const useSessionForkStartupAttemptId = (): string | null => use(SessionForkStartupContext);

/** The Fork action of the open session, or null for a session that cannot fork. */
export const useSessionFork = (): SessionForkActions | null => use(SessionForkContext);

/**
 * Gives the transcript the Fork action of the open session. A task session forks at once and the
 * screen then shows the fork. A chat opens the Fork Chat sheet, which asks where the fork works.
 * A Read-only Session View and a session without an owner offer no fork.
 */
export function SessionForkProvider({
  task,
  children,
}: PropsWithChildren<{
  /** The loaded task of a task session, or null. */
  task: TaskCard | null;
}>): ReactElement {
  const { target, interaction } = useSessionScreen();
  const queryClient = useQueryClient();
  const store = useAgentSessionsContext();
  const router = useRouter();
  const navigation = useNavigation();
  const { feedback, startupAttempts } = useClientConnection();
  const visibleHandoff = useVisibleHandoff();
  const [startupAttemptId, setStartupAttemptId] = useState<string | null>(null);
  const startupAttempt = useStartupAttempt(startupAttemptId);
  const inlineOrigin = useRef<{ attemptId: string; sessionKey: string | null } | null>(null);
  // A blur or an unmount moves the inline fork startup to the startup overlay.
  useFocusEffect(
    useCallback(
      () => () => {
        if (inlineOrigin.current)
          startupAttempts.continueInBackground(inlineOrigin.current.attemptId);
      },
      [startupAttempts],
    ),
  );
  const pending = useSessionForkRequests(queryClient);
  const { owner, readOnly, identity, sessionKey } = target;
  const { workspaceId } = target.workspace;
  // A fork that ends after the user left this session shows no other session in its place.
  const shownSession = useRef<string | null>(sessionKey);
  useEffect(() => {
    shownSession.current = sessionKey;
    return () => {
      shownSession.current = null;
    };
  }, [sessionKey]);
  const openReadyFork = useCallback(
    (attemptId: string) => {
      const attempt = startupAttempts.getAttempt(attemptId);
      const destination = attempt?.navigationTarget;
      if (
        !navigation.isFocused() ||
        inlineOrigin.current?.attemptId !== attemptId ||
        shownSession.current !== inlineOrigin.current.sessionKey ||
        attempt?.presentation !== "inline" ||
        !startupAttempts.isReadyForHandoff(attemptId) ||
        destination?.kind !== "task_session"
      )
        return;
      router.setParams(switchedSessionParams(destination.workspaceId, destination.identity));
      startupAttempts.handoff(attemptId);
    },
    [navigation, router, startupAttempts],
  );
  useRepairedStartupHandoff(startupAttempt, false, openReadyFork);
  const disabledReason = mobileSessionForkDisabledReason({ owner, task, interaction });
  const supported = useReplyForkSupport(identity, target.runtimeProfileId);
  const actions = useMemo<SessionForkActions | null>(() => {
    if (!supported || readOnly || owner.kind === "none") return null;
    const isPending = (point: AgentSessionForkPoint) =>
      pending.has(sessionForkRequestKey(workspaceId, identity, point));
    if (owner.kind === "chat") {
      const chatId = owner.record.id;
      return {
        disabledReason,
        isPending,
        onFork: (point) => {
          if (disabledReason || isPending(point)) return;
          router.push(routes.forkChat(workspaceId, chatId, point.messageId));
        },
      };
    }
    const { taskId, role } = owner;
    return {
      disabledReason,
      isPending,
      onFork: (point) => {
        if (disabledReason || isPending(point)) return;
        const startedIn = shownSession.current;
        let submittedAttemptId: string | null = null;
        void forkTaskSession(
          queryClient,
          store,
          {
            ...identity,
            workspaceId,
            sessionScope: { kind: "workflow", workspaceId, taskId, role },
            forkPoint: point,
          },
          {
            workspaceId,
            presentation: "inline",
            onAttempt: (id) => {
              submittedAttemptId = id;
              if (inlineOrigin.current)
                startupAttempts.continueInBackground(inlineOrigin.current.attemptId);
              inlineOrigin.current = { attemptId: id, sessionKey: startedIn };
              setStartupAttemptId(id);
            },
          },
        ).then(
          () => {
            // The fork is a session of the same task, so the screen switches to it in place.
            visibleHandoff(() => {
              if (submittedAttemptId) openReadyFork(submittedAttemptId);
            });
          },
          (cause: unknown) => {
            if (!submittedAttemptId)
              feedback.show("error", "Could not fork session", {
                description: errorMessage(cause),
              });
          },
        );
      },
    };
  }, [
    supported,
    disabledReason,
    feedback,
    identity,
    owner,
    openReadyFork,
    pending,
    queryClient,
    readOnly,
    router,
    store,
    workspaceId,
    startupAttempts,
    visibleHandoff,
  ]);
  return (
    <SessionForkStartupContext value={supported && !readOnly ? startupAttemptId : null}>
      <SessionForkContext value={actions}>{children}</SessionForkContext>
    </SessionForkStartupContext>
  );
}
