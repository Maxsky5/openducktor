import type { AgentMessageQueueAction } from "@openducktor/contracts";
import type { AgentEnginePort } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { errorMessage } from "../../../lib/errors";
import { getAcceptedMessageAfterSendFailure } from "../../agent-runtime-services";
import type { AgentMessageQueuesStore } from "../../agent-message-queues-store";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";
import type { UpdateSession } from "../events/session-event-types";
import {
  type ReadSessionSnapshot,
  requireLoadedSession,
  requireWorkspaceId,
} from "../support/session-invariants";
import { toBoundRuntimeSessionRef } from "../support/session-runtime-ref";
import { appendSendFailureNotice, upsertAcceptedUserMessage } from "./send-agent-message";

type MessageQueueActionDependencies = {
  workspaceId: string | null;
  adapter: Pick<AgentEnginePort, "manageMessageQueue">;
  messageQueues: Pick<AgentMessageQueuesStore, "apply" | "getQueue" | "whenSettled">;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
};

export const createManageAgentMessageQueue =
  (dependencies: MessageQueueActionDependencies) =>
  async (identity: AgentSessionIdentity, action: AgentMessageQueueAction): Promise<void> => {
    const workspaceId = requireWorkspaceId(dependencies.workspaceId);
    if ("submissionId" in action) await dependencies.messageQueues.whenSettled(action.submissionId);
    // A recovered queue keeps its target while its session is not loaded.
    const queued = dependencies.messageQueues.getQueue({ ...identity, workspaceId });
    const session = dependencies.readSessionSnapshot(identity);
    const target =
      queued?.target ??
      toBoundRuntimeSessionRef(
        workspaceId,
        requireLoadedSession(dependencies.readSessionSnapshot, identity),
        "manage queued messages",
      );
    try {
      const result = await dependencies.adapter.manageMessageQueue({ ...target, action });
      dependencies.messageQueues.apply(result.queue);
      if (result.acceptedMessage && session) {
        upsertAcceptedUserMessage(session, result.acceptedMessage, dependencies.updateSession);
      }
    } catch (error) {
      const acceptedMessage =
        error instanceof HostInvokeError ? getAcceptedMessageAfterSendFailure(error, target) : null;
      if (!acceptedMessage || !session) throw error;
      // The agent received the message, so it shows once and the later failure becomes a notice.
      upsertAcceptedUserMessage(session, acceptedMessage, dependencies.updateSession);
      appendSendFailureNotice(session, errorMessage(error), dependencies.updateSession, false);
    }
  };
