import type {
  AgentMessageQueueSnapshot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { createListeners } from "../lib/listeners";

/** A renderer copy of the message queues that the host owns. */
export type AgentMessageQueuesStore = {
  clearWorkspace: (workspaceId: string) => void;
  subscribe: (listener: () => void) => () => void;
  /** Returns the queue of one session, or null when it has no message and no pause. */
  getQueue: (ref: AgentSessionLiveRef | null) => AgentMessageQueueSnapshot | null;
  /** A connection snapshot replaces every queue of its workspace on its runner. */
  replaceWorkspace: (
    scope: RunnerWorkspaceRef,
    queues: readonly AgentMessageQueueSnapshot[],
  ) => void;
  /** An older revision cannot replace a newer one, so late command results are safe. */
  apply: (queue: AgentMessageQueueSnapshot) => void;
  /**
   * Removes the queue entry of a message that the runtime accepted. The reader calls it in
   * the step that adds the message to the transcript, so both change in one render.
   */
  removeAccepted: (ref: AgentSessionLiveRef, submissionId: string) => void;
};

const isVisibleQueue = (queue: AgentMessageQueueSnapshot): boolean =>
  queue.entries.length > 0 || queue.pause !== null;

export const createAgentMessageQueuesStore = (): AgentMessageQueuesStore => {
  let queues = new Map<string, AgentMessageQueueSnapshot>();
  const listeners = createListeners();

  const replaceWorkspace: AgentMessageQueuesStore["replaceWorkspace"] = (scope, nextQueues) => {
    const next = new Map(
      [...queues].filter(
        ([, { target }]) =>
          target.runnerId !== scope.runnerId || target.workspaceId !== scope.workspaceId,
      ),
    );
    for (const queue of nextQueues) next.set(agentSessionRefKey(queue.target), queue);
    queues = next;
    listeners.notify();
  };
  const apply: AgentMessageQueuesStore["apply"] = (queue) => {
    const key = agentSessionRefKey(queue.target);
    const current = queues.get(key);
    if (current && current.revision >= queue.revision) return;
    queues = new Map(queues).set(key, queue);
    listeners.notify();
  };
  const removeAccepted: AgentMessageQueuesStore["removeAccepted"] = (ref, submissionId) => {
    const key = agentSessionRefKey(ref);
    const current = queues.get(key);
    if (!current?.entries.some((entry) => entry.submissionId === submissionId)) return;
    // The revision stays, so the host update that removes the entry still applies.
    const entries = current.entries.filter((entry) => entry.submissionId !== submissionId);
    queues = new Map(queues).set(key, { ...current, entries });
    listeners.notify();
  };

  return {
    subscribe: listeners.subscribe,
    getQueue: (ref) => {
      if (!ref) return null;
      const queue = queues.get(agentSessionRefKey(ref));
      return queue && isVisibleQueue(queue) ? queue : null;
    },
    clearWorkspace: (workspaceId) => {
      queues = new Map([...queues].filter(([, queue]) => queue.target.workspaceId !== workspaceId));
      listeners.notify();
    },
    replaceWorkspace,
    apply,
    removeAccepted,
  };
};
