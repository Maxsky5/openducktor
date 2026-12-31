import type {
  AgentMessageQueueSnapshot,
  AgentMessageTarget,
  AgentQueuedMessage,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { createListeners } from "../lib/listeners";

/** A renderer copy of the message queues that the host owns. */
export type AgentMessageQueuesStore = {
  /** Shows a sent message at the end of the queue until the host reports it or the send settles. */
  showSent: (
    target: AgentMessageTarget,
    message: Pick<AgentQueuedMessage, "submissionId" | "parts">,
  ) => void;
  /** Ends the wait of a shown message. The queue then holds only what the host reported. */
  settleSent: (submissionId: string) => void;
  /** Resolves when the host answered the send of a shown message. An action on it waits for that. */
  whenSettled: (submissionId: string) => Promise<void>;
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
  /** Returns the queue that the host reported last, without the sent messages of this client. */
  apply: (queue: AgentMessageQueueSnapshot) => AgentMessageQueueSnapshot;
  /**
   * Removes the queue entry of a message that the runtime accepted. The reader calls it in
   * the step that adds the message to the transcript, so both change in one render.
   */
  removeAccepted: (ref: AgentSessionLiveRef, submissionId: string) => void;
};

const isVisibleQueue = (queue: AgentMessageQueueSnapshot): boolean =>
  queue.entries.length > 0 || queue.pause !== null;

type SentMessage = {
  key: string;
  target: AgentMessageTarget;
  entry: AgentQueuedMessage;
  settled: PromiseWithResolvers<void>;
};

export const createAgentMessageQueuesStore = (): AgentMessageQueuesStore => {
  let queues = new Map<string, AgentMessageQueueSnapshot>();
  const sent = new Map<string, SentMessage>();
  // The queue of a session with its sent messages. It keeps its identity until one of them changes.
  const shownQueues = new Map<string, AgentMessageQueueSnapshot | null>();
  const listeners = createListeners();
  const notify = (): void => {
    shownQueues.clear();
    listeners.notify();
  };
  const readShownQueue = (key: string): AgentMessageQueueSnapshot | null => {
    const queue = queues.get(key);
    const waiting = [...sent.values()].filter((message) => message.key === key);
    const [first] = waiting;
    if (!first) return queue && isVisibleQueue(queue) ? queue : null;
    return {
      ...(queue ?? { target: first.target, revision: 0, pause: null }),
      entries: [...(queue?.entries ?? []), ...waiting.map(({ entry }) => entry)],
    };
  };

  const dropSent = (submissionId: string): boolean => {
    sent.get(submissionId)?.settled.resolve();
    return sent.delete(submissionId);
  };
  const settleSent = (submissionId: string): void => {
    if (dropSent(submissionId)) notify();
  };
  /** The host entry takes the place of the sent message with the same submission ID. */
  const dropReported = (queue: AgentMessageQueueSnapshot): void => {
    for (const { submissionId } of queue.entries) dropSent(submissionId);
  };
  const showSent: AgentMessageQueuesStore["showSent"] = (target, { submissionId, parts }) => {
    sent.set(submissionId, {
      key: agentSessionRefKey(target),
      target,
      entry: { submissionId, parts, queuedAt: new Date().toISOString(), state: "queued" },
      settled: Promise.withResolvers(),
    });
    notify();
  };

  const replaceWorkspace: AgentMessageQueuesStore["replaceWorkspace"] = (scope, nextQueues) => {
    const next = new Map(
      [...queues].filter(
        ([, { target }]) =>
          target.runnerId !== scope.runnerId || target.workspaceId !== scope.workspaceId,
      ),
    );
    for (const queue of nextQueues) {
      next.set(agentSessionRefKey(queue.target), queue);
      dropReported(queue);
    }
    queues = next;
    notify();
  };
  const apply: AgentMessageQueuesStore["apply"] = (queue) => {
    const key = agentSessionRefKey(queue.target);
    const current = queues.get(key);
    if (current && current.revision >= queue.revision) return current;
    dropReported(queue);
    queues = new Map(queues).set(key, queue);
    notify();
    return queue;
  };
  const removeAccepted: AgentMessageQueuesStore["removeAccepted"] = (ref, submissionId) => {
    settleSent(submissionId);
    const key = agentSessionRefKey(ref);
    const current = queues.get(key);
    if (!current?.entries.some((entry) => entry.submissionId === submissionId)) return;
    // The revision stays, so the host update that removes the entry still applies.
    const entries = current.entries.filter((entry) => entry.submissionId !== submissionId);
    queues = new Map(queues).set(key, { ...current, entries });
    notify();
  };

  return {
    subscribe: listeners.subscribe,
    showSent,
    settleSent,
    whenSettled: async (submissionId) => sent.get(submissionId)?.settled.promise,
    getQueue: (ref) => {
      if (!ref) return null;
      const key = agentSessionRefKey(ref);
      const shown = shownQueues.get(key);
      if (shown !== undefined) return shown;
      const queue = readShownQueue(key);
      shownQueues.set(key, queue);
      return queue;
    },
    clearWorkspace: (workspaceId) => {
      queues = new Map([...queues].filter(([, queue]) => queue.target.workspaceId !== workspaceId));
      notify();
    },
    replaceWorkspace,
    apply,
    removeAccepted,
  };
};
