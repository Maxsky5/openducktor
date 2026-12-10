import type {
  AgentMessageQueueSnapshot,
  AgentMessageTarget,
  AgentSessionLiveRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import {
  type MessageQueue,
  type QueueEntry,
  type SubmittedContent,
  snapshotOf,
} from "./agent-message-queue-model";

/**
 * Owns the live message queues of all sessions. It numbers their revisions and edits, publishes
 * their snapshots, and forgets a queue that has nothing left to keep.
 */
export const createQueueRegistry = ({
  publishSnapshot,
  now,
  isWorkspaceBlocked,
}: {
  readonly publishSnapshot: (snapshot: AgentMessageQueueSnapshot) => void;
  readonly now: () => string;
  readonly isWorkspaceBlocked?: ((workspaceId: string) => boolean) | undefined;
}) => {
  const queues = new Map<string, MessageQueue>();
  // One sequence for every queue, so a removed and re-created queue still moves forward. It starts
  // at the start time, so a late reply from an earlier host run has a lower revision.
  let revisionSequence = Date.parse(now());

  /**
   * Forgets a queue that has nothing to keep. Use it only with the current queue of a session,
   * because a newer queue can have the same key.
   */
  const forgetIfUnused = (queue: MessageQueue): void => {
    if (queues.get(queue.key) === queue && isUnusedQueue(queue)) queues.delete(queue.key);
  };

  return {
    all: () => [...queues.values()],
    hydrate: (target: AgentMessageTarget): MessageQueue => {
      const key = agentSessionRefKey(target);
      const queue = createQueue(key, target);
      queue.durable = true;
      queue.revision = ++revisionSequence;
      queues.set(key, queue);
      return queue;
    },
    rekey: (queue: MessageQueue, repoPath: string) => {
      const target = { ...queue.target, repoPath };
      const key = agentSessionRefKey(target);
      const updated = {
        ...queue,
        key,
        target,
        entries: queue.entries.map((entry) => ({
          ...entry,
          content: { ...entry.content, repoPath },
        })),
      };
      queues.delete(queue.key);
      queues.set(key, updated);
      return updated;
    },
    find: (key: string): MessageQueue | undefined => queues.get(key),
    findFor: (ref: AgentSessionLiveRef): MessageQueue | undefined =>
      queues.get(agentSessionRefKey(ref)),
    queueFor: (content: SubmittedContent): MessageQueue => {
      const target = targetOf(content);
      const key = agentSessionRefKey(target);
      const existing = queues.get(key);
      if (existing) {
        existing.target = target;
        return existing;
      }
      const created = createQueue(key, target);
      queues.set(key, created);
      return created;
    },
    /** Publishes the queue and returns its snapshot. An empty queue is then forgotten. */
    publish: (queue: MessageQueue): AgentMessageQueueSnapshot => {
      revisionSequence += 1;
      queue.revision = revisionSequence;
      const snapshot = snapshotOf(queue);
      publishSnapshot(snapshot);
      forgetIfUnused(queue);
      return snapshot;
    },
    forgetIfUnused,
    enqueue: (
      queue: MessageQueue,
      content: SubmittedContent,
      position: "first" | "last",
    ): QueueEntry => {
      const entry: QueueEntry = {
        submissionId: content.submissionId,
        queuedAt: now(),
        content,
        state: "queued",
      };
      queue.entries = position === "first" ? [entry, ...queue.entries] : [...queue.entries, entry];
      return entry;
    },
    nextEditId: (): string => crypto.randomUUID(),
    /** Lists the queues of one repository that still keep messages or a pause. */
    list: (repoPath: string): AgentMessageQueueSnapshot[] =>
      [...queues.values()]
        .filter(
          (queue) =>
            queue.target.repoPath === repoPath &&
            !isWorkspaceBlocked?.(queue.target.sessionScope.workspaceId) &&
            hasQueueState(queue),
        )
        .map(snapshotOf),
  };
};

const targetOf = ({
  repoPath,
  runtimeKind,
  workingDirectory,
  externalSessionId,
  sessionScope,
}: AgentMessageTarget): AgentMessageTarget => ({
  repoPath,
  runtimeKind,
  workingDirectory,
  externalSessionId,
  sessionScope,
});

const createQueue = (key: string, target: AgentMessageTarget): MessageQueue => ({
  key,
  target,
  revision: 0,
  entries: [],
  pause: null,
  sendingNewTurn: false,
  queuedSteerInFlight: false,
  completedTurns: 0,
});

const hasQueueState = (queue: MessageQueue) =>
  queue.entries.length > 0 || queue.pause !== null || queue.sendingNewTurn;

const isUnusedQueue = (queue: MessageQueue) => !hasQueueState(queue) && !queue.queuedSteerInFlight;
