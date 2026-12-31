import type { AgentModelSelection } from "@openducktor/core";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { useClientConnection } from "../../connection/client-connection-react";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import { reportModelUpdateError } from "../model-selection/model-update-error";
import { useAgentOperationsContext } from "../session-contexts";
import { useAgentSessionField } from "../session-store-hooks";
import type { ChatStart } from "./chat-starts";
import type { StartupAttempt } from "./startup-attempt-store";
import { findStartOfSession } from "./startup-navigation";
import {
  useStartupAttemptsSelector,
  useWorkspaceSessionStartupField,
} from "./use-startup-attempts";

/** The session start of this chat that runs now, or null. */
export const useChatStart = (chatKey: string | null | undefined): ChatStart | null => {
  const { chatStarts } = useClientConnection();
  const read = useCallback(() => (chatKey ? chatStarts.get(chatKey) : null), [chatKey, chatStarts]);
  return useSyncExternalStore(chatStarts.subscribe, read, read);
};

/** The model that this chat shows while its first message starts a session, or null. */
export const useNextSessionModel = (chatKey: string | null): AgentModelSelection | null => {
  const { chatStarts } = useClientConnection();
  const read = useCallback(
    () => (chatKey ? chatStarts.shownModel(chatKey) : null),
    [chatKey, chatStarts],
  );
  return useSyncExternalStore(chatStarts.subscribe, read, read);
};

/** Chooses the model of the next message while a session starts, or tells why it cannot. */
export const chooseNextSessionModel = (
  { chatStarts, feedback }: Pick<ClientConnection, "chatStarts" | "feedback">,
  chatKey: string,
  selection: AgentModelSelection,
): boolean => {
  const isChosen = chatStarts.chooseModel(chatKey, selection);
  if (!isChosen)
    feedback.show("info", "The session keeps its runtime", {
      description: "Select a model of the runtime that starts the session.",
    });
  return isChosen;
};

/** Gives the chosen model to the started session. The session writes it after its first message. */
export const giveNextModelToSession = (
  { chatStarts, feedback }: Pick<ClientConnection, "chatStarts" | "feedback">,
  chatKey: string,
  session: AgentSessionIdentity,
  updateAgentSessionModel: AgentOperationsContextValue["updateAgentSessionModel"],
): void => {
  const selection = chatStarts.takeModel(chatKey);
  if (!selection) return;
  void updateAgentSessionModel(session, selection).catch((cause: unknown) =>
    reportModelUpdateError(feedback, cause),
  );
};

/** True while the selected session is the one that a start of this client brought. */
export const useIsStartedSession = (
  workspaceId: string | null,
  identity: AgentSessionIdentity | null,
): boolean =>
  useStartupAttemptsSelector(
    useCallback(
      (attempts) =>
        identity !== null && findStartOfSession(attempts, workspaceId, identity) !== null,
      [identity, workspaceId],
    ),
  );

/**
 * Gives the chosen model of a chat to the session that it started, once the session is loaded.
 * Returns the model that the chat shows until then.
 */
export const useGiveNextSessionModel = (
  chatKey: string | null,
  identity: AgentSessionIdentity | null,
): AgentModelSelection | null => {
  const connection = useClientConnection();
  const { updateAgentSessionModel } = useAgentOperationsContext();
  const selection = useNextSessionModel(chatKey);
  const isLoaded = useAgentSessionField(identity, "externalSessionId") !== undefined;
  useLayoutEffect(() => {
    if (chatKey && selection && identity && isLoaded)
      giveNextModelToSession(connection, chatKey, identity, updateAgentSessionModel);
  }, [chatKey, connection, identity, isLoaded, selection, updateAgentSessionModel]);
  return selection;
};

const draftOf = (attempt: StartupAttempt | null): string | null =>
  attempt?.origin.scope.kind === "workspace" ? (attempt.origin.scope.draftId ?? null) : null;

/**
 * The next model of a workspace session that starts. The chat shows it until the session is bound
 * and loaded, and then the session takes it.
 */
export const useStartedSessionNextModel = ({
  workspaceId,
  sessionId,
  identity,
}: {
  workspaceId: string;
  sessionId: string | null;
  identity: AgentSessionIdentity | null;
}) => {
  const connection = useClientConnection();
  const draftId = useWorkspaceSessionStartupField(workspaceId, sessionId, draftOf);
  const selection = useGiveNextSessionModel(draftId, identity);
  const choose = useCallback(
    (next: AgentModelSelection | null) => {
      if (draftId && next) chooseNextSessionModel(connection, draftId, next);
    },
    [connection, draftId],
  );
  return { selection, choose };
};
