import type { AgentSessionAssociation } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { insertTerminalExcerptInDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { toAgentChatDraftStorageKey } from "@openducktor/frontend-core/drafts/agent-chat-draft-storage";
import { isAgentSessionBlockedOnInput } from "@openducktor/frontend-core/lib/agent-session-waiting-input";
import { getClientConnectionId } from "@openducktor/frontend-core/lib/per-connection";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import {
  type SessionHandoffOwner,
  useSessionHandoffEditability,
} from "@openducktor/frontend-core/sessions/send/use-session-handoff-editability";
import {
  createTerminalChatBindingKey,
  useGuardedTerminalChatTarget,
} from "@openducktor/frontend-core/terminals/terminal-chat-target";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useCallback, useMemo } from "react";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import type { WorkOwner } from "@/features/work-owner/work-owner-context";
import type { TerminalRouteContext } from "@/navigation/terminal-route-params";
import type {
  TerminalChatActionConfig,
  TerminalPageOutbound,
} from "@/rich-content/isolated-page/terminal-page-messages";
import {
  matchesTaskWorkflowAssociation,
  resolveTerminalCandidateSession,
  resolveTerminalChatDestination,
} from "./terminal-chat-destination";

type SessionEditFacts = {
  association: AgentSessionAssociation | null;
  isWaitingInput: boolean;
};

const NO_SESSION_FACTS: SessionEditFacts = Object.freeze({
  association: null,
  isWaitingInput: false,
});

const selectSessionEditFacts = (session: AgentSessionState | null): SessionEditFacts => {
  if (!session) return NO_SESSION_FACTS;
  return {
    association: session.sessionAssociation,
    isWaitingInput: isAgentSessionBlockedOnInput(session),
  };
};

const resolveHandoffOwner = (
  owner: WorkOwner,
  association: AgentSessionAssociation | null,
  routeReadOnly: boolean,
): SessionHandoffOwner | null => {
  if (routeReadOnly) return null;
  if (owner.ref.kind === "chat" && owner.record) {
    return {
      kind: "chat",
      workspaceId: owner.workspace.workspaceId,
      record: owner.record,
    };
  }
  if (owner.ref.kind === "task" && matchesTaskWorkflowAssociation(association, owner.ref)) {
    return {
      kind: "task",
      workspaceId: owner.ref.workspaceId,
      taskId: owner.ref.taskId,
      role: association.role,
    };
  }
  return null;
};

export type TerminalChatBridge = Readonly<{
  chatAction: TerminalChatActionConfig | undefined;
  handleMessage: (message: TerminalPageOutbound) => boolean;
}>;

/** Connects a mobile terminal page's Add to chat action to the verified destination draft. */
export function useTerminalChatBridge({
  owner,
  routeContext,
  terminalId,
  terminalName,
  active,
  pageKey,
}: {
  owner: WorkOwner;
  routeContext: TerminalRouteContext;
  terminalId: string;
  terminalName: string;
  active: boolean;
  pageKey: string;
}): TerminalChatBridge {
  const connection = useClientConnection();
  const { drafts, feedback } = connection;
  const candidateIdentity = useStableAgentSessionIdentity(
    resolveTerminalCandidateSession(owner.ref, routeContext),
  );
  const sessionFacts = useSessionSelector(candidateIdentity, selectSessionEditFacts);
  const routeReadOnly = routeContext.readOnly;
  const handoffOwner = useMemo(
    () => resolveHandoffOwner(owner, sessionFacts.association, routeReadOnly),
    [owner, routeReadOnly, sessionFacts.association],
  );
  const { taskHandoff, isReadOnlyByHandoff } = useSessionHandoffEditability(
    handoffOwner,
    candidateIdentity,
    !routeReadOnly,
  );

  // The sessions of a task handoff run on the runner of the candidate session.
  const taskDraftAnchor = useStableAgentSessionIdentity(
    taskHandoff && candidateIdentity
      ? { ...taskHandoff.chat.first, runnerId: candidateIdentity.runnerId }
      : null,
  );
  const chatRecordId = owner.record?.id ?? null;
  const chatArchived = owner.record !== null && owner.record.archivedAt !== null;
  const destination = useMemo(
    () =>
      resolveTerminalChatDestination({
        ownerRef: owner.ref,
        chatRecordId,
        chatArchived,
        routeContext,
        sessionAssociation: sessionFacts.association,
        isWaitingInput: sessionFacts.isWaitingInput,
        isReadOnlyByHandoff,
        taskDraftAnchor,
      }),
    [
      chatArchived,
      chatRecordId,
      isReadOnlyByHandoff,
      owner.ref,
      routeContext,
      sessionFacts.association,
      sessionFacts.isWaitingInput,
      taskDraftAnchor,
    ],
  );

  const draftWriter = useMemo(
    () =>
      destination
        ? {
            targetKey: toAgentChatDraftStorageKey(destination.identity),
            insert: (excerpt: TerminalExcerpt) =>
              drafts.chat.update(
                destination.identity,
                destination.taskId,
                (draft) => insertTerminalExcerptInDraft(draft, excerpt)?.draft ?? null,
              ),
          }
        : null,
    [destination, drafts.chat],
  );

  const bindingKey =
    draftWriter !== null
      ? createTerminalChatBindingKey([
          String(getClientConnectionId(connection)),
          pageKey,
          owner.key,
          terminalId,
          draftWriter.targetKey,
        ])
      : null;

  const notifyAppended = useCallback(() => {
    feedback.show("success", "Added to chat");
  }, [feedback]);

  const target = useGuardedTerminalChatTarget({
    bindingKey,
    draftWriter,
    enabled: active,
    onAppended: notifyAppended,
  });

  const targetKey = target?.bindingKey ?? null;
  const chatAction = useMemo<TerminalChatActionConfig | undefined>(
    () => (targetKey !== null ? { key: targetKey, terminalName } : undefined),
    [targetKey, terminalName],
  );

  const handleMessage = useCallback(
    (message: TerminalPageOutbound): boolean => {
      if (message.type !== "terminal_chat_excerpt") return false;
      if (target && message.key === target.bindingKey) {
        target.appendExcerpt({
          terminalName: message.terminalName,
          firstRow: message.firstRow,
          lastRow: message.lastRow,
          text: message.text,
        });
      }
      return true;
    },
    [target],
  );

  return useMemo(() => ({ chatAction, handleMessage }), [chatAction, handleMessage]);
}
