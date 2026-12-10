import type { AgentMessageTarget, AgentSessionUserMessagePart } from "@openducktor/contracts";
import { Effect, Equal } from "effect";
import {
  errorMessage,
  findInCauseChain,
  isPathNotFoundError,
  type HostError,
} from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import type {
  ClearedQueueEntry,
  PersistedQueueEntry,
  PersistedQueueState,
  SessionMessageQueueStorePort,
} from "../../ports/session-message-queue-store-port";
import type { QueueAttachments } from "../../ports/queue-attachment-port";
import {
  actionError,
  type MessageQueue,
  type QueueEntry,
  type SubmittedContent,
} from "./agent-message-queue-model";
import type { QueuedSubmissionCommit } from "./agent-message-queue-admission";
import type { createQueueRegistry } from "./agent-message-queue-registry";

export type QueuePersistenceDependencies = {
  store: SessionMessageQueueStorePort;
  attachments: QueueAttachments;
  ownsQueue: (target: AgentMessageTarget) => Effect.Effect<boolean, HostError>;
  canonicalizeRepoPath: (repoPath: string) => Effect.Effect<string, HostError>;
  onBackgroundFailure: (failure: HostError) => void;
};

/** Copies the attachments of an entry into its queue folder. */
export type KeepAttachments = (
  entry: QueueEntry,
  retainOnFailure?: boolean,
) => Effect.Effect<void, HostError>;

const savedEntry = (entry: QueueEntry): PersistedQueueEntry => ({
  submissionId: entry.submissionId,
  queuedAt: entry.queuedAt,
  parts: entry.content.parts,
  state: entry.state === "editing" ? "queued" : entry.state,
  error: entry.error ?? null,
  unknownMessageId: entry.unknownMessageId ?? null,
});

const savedState = (queue: MessageQueue): PersistedQueueState => ({
  entries: queue.entries.map(savedEntry),
  pause: queue.pause,
});

const hasAttachments = (parts: readonly AgentSessionUserMessagePart[]) =>
  parts.some((part) => part.kind === "attachment");

/**
 * Saves each queue change before memory and clients see it. Only queues of saved sessions are
 * durable; a transient child session keeps its queue in memory.
 */
export const createQueuePersistence = (
  registry: ReturnType<typeof createQueueRegistry>,
  storage: QueuePersistenceDependencies,
) => {
  const gate = createSerialGate();
  const report = (failure: HostError) => Effect.sync(() => storage.onBackgroundFailure(failure));
  const prune = (entry: ClearedQueueEntry, parts: readonly AgentSessionUserMessagePart[]) =>
    storage.attachments.prune(entry, parts).pipe(Effect.catch(report));

  const mutate = <A, E>(
    queue: MessageQueue,
    apply: (draft: MessageQueue, keep: KeepAttachments) => Effect.Effect<A, E>,
    options?: {
      commit?: QueuedSubmissionCommit;
      /** Writes even an unchanged queue, to confirm the saved state after a failed write. */
      confirmWrite?: boolean;
      onCommitted?: () => void;
      onObsolete?: () => A;
    },
  ) =>
    gate.run(
      queue.key,
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (registry.find(queue.key) !== queue)
            return options?.onObsolete
              ? options.onObsolete()
              : yield* actionError("This message is no longer in the queue.");
          const workspaceId = queue.target.sessionScope.workspaceId;
          const before = savedState(queue);
          const draft = { ...queue, entries: queue.entries.map((entry) => ({ ...entry })) };
          // Entries whose attachment folder this change wrote to.
          const kept = new Set<string>();
          const keep: KeepAttachments = (entry, retainOnFailure = false) => {
            if (!queue.durable) return Effect.void;
            kept.add(entry.submissionId);
            if (!hasAttachments(entry.content.parts)) return Effect.void;
            return storage.attachments
              .keep({ workspaceId, submissionId: entry.submissionId }, entry.content.parts)
              .pipe(
                Effect.map((parts) => {
                  entry.content = { ...entry.content, parts };
                }),
                Effect.catch((error) => {
                  // A message with an unknown result must stay, even without its attachments.
                  if (!retainOnFailure) return Effect.fail(error);
                  entry.error = `${entry.error ?? ""} ${errorMessage(error)}`.trim();
                  entry.unavailableAttachmentIds = entry.content.parts.flatMap((part) =>
                    part.kind === "attachment" ? [part.attachment.id] : [],
                  );
                  return Effect.void;
                }),
              );
          };
          const savedParts = (submissionId: string) =>
            before.entries.find((entry) => entry.submissionId === submissionId)?.parts;
          let committed = false;
          const commitMemory = () => {
            queue.entries = draft.entries;
            queue.pause = draft.pause;
            committed = true;
            options?.onCommitted?.();
          };
          const value = yield* Effect.gen(function* () {
            const value = yield* apply(draft, keep);
            const write = { target: queue.target, before, after: savedState(draft) };
            if (options?.commit) {
              if (!queue.durable || queue.target.sessionScope.kind !== "workflow")
                return yield* actionError("Queued feedback requires a saved workflow session.");
              yield* options.commit(write, commitMemory);
              return value;
            }
            if (queue.durable && (options?.confirmWrite || !Equal.equals(before, write.after)))
              yield* storage.store.write(write);
            commitMemory();
            return value;
          }).pipe(
            Effect.onExit(() =>
              committed
                ? Effect.void
                : Effect.forEach(
                    kept,
                    (submissionId) =>
                      prune({ workspaceId, submissionId }, savedParts(submissionId) ?? []),
                    { discard: true },
                  ),
            ),
          );
          // Delete the files that no saved entry names anymore.
          for (const entry of before.entries) {
            if (!hasAttachments(entry.parts)) continue;
            const current = queue.entries.find(
              (candidate) => candidate.submissionId === entry.submissionId,
            );
            if (!current || kept.has(entry.submissionId))
              yield* prune(
                { workspaceId, submissionId: entry.submissionId },
                current?.content.parts ?? [],
              );
          }
          return value;
        }),
      ),
    );

  const initialize = (recovered: (queue: MessageQueue) => void) =>
    Effect.gen(function* () {
      const saved = yield* storage.store.loadAndRecoverAll();
      for (const { target, closed, entries, pause } of saved) {
        const repoPath = closed
          ? target.repoPath
          : yield* storage.canonicalizeRepoPath(target.repoPath).pipe(
              Effect.catchIf(
                (failure) => findInCauseChain(failure, isPathNotFoundError) !== null,
                () => Effect.succeed(target.repoPath),
              ),
            );
        const queue = registry.hydrate({ ...target, repoPath });
        queue.pause = pause;
        queue.entries = yield* Effect.forEach(entries, (entry) =>
          storage.attachments.verify(entry.parts).pipe(
            Effect.map((missing): QueueEntry => ({
              submissionId: entry.submissionId,
              state: entry.state,
              queuedAt: entry.queuedAt,
              content: {
                ...queue.target,
                submissionId: entry.submissionId,
                parts: entry.parts,
              },
              ...(entry.error !== null && { error: entry.error }),
              ...(entry.unknownMessageId !== null && {
                unknownMessageId: entry.unknownMessageId,
              }),
              ...(missing.length && { unavailableAttachmentIds: missing.map(({ id }) => id) }),
            })),
          ),
        );
        recovered(queue);
      }
      yield* storage.attachments
        .sweep(
          saved.flatMap(({ target, entries }) =>
            entries.map((entry) => ({
              entry: {
                workspaceId: target.sessionScope.workspaceId,
                submissionId: entry.submissionId,
              },
              parts: entry.parts,
            })),
          ),
        )
        .pipe(Effect.catch(report));
    });

  const holdAfterWriteFailure = (queue: MessageQueue, failure: HostError) =>
    Effect.sync(() => {
      // A removed queue has nothing to hold.
      if (registry.find(queue.key) !== queue) return undefined;
      queue.pauseHold = { blocksDelivery: true, writeFailed: true };
      registry.publish(queue);
      storage.onBackgroundFailure(failure);
      return undefined;
    });

  return {
    mutate,
    mutateObserved: <A>(queue: MessageQueue, apply: (draft: MessageQueue) => Effect.Effect<A>) =>
      mutate<A | undefined, never>(queue, apply, { onObsolete: () => undefined }).pipe(
        Effect.catch((failure) => holdAfterWriteFailure(queue, failure)),
      ),
    holdAfterWriteFailure,
    initialize,
    /** Deletes the attachment folders of entries whose queues their owner deleted. */
    removeEntries: (entries: readonly ClearedQueueEntry[]) =>
      Effect.forEach(entries, (entry) => prune(entry, []), { discard: true }),
    determineOwner: (queue: MessageQueue) =>
      queue.durable !== undefined
        ? Effect.void
        : storage.ownsQueue(queue.target).pipe(
            Effect.map((durable) => {
              queue.durable = durable;
            }),
          ),
    materialize: (queue: MessageQueue, content: SubmittedContent) =>
      queue.durable
        ? storage.attachments
            .materialize(content.parts)
            .pipe(Effect.map((parts) => ({ ...content, parts })))
        : Effect.succeed(content),
    unavailable: (queue: MessageQueue, parts: AgentSessionUserMessagePart[]) =>
      queue.durable
        ? storage.attachments
            .verify(parts)
            .pipe(Effect.map((missing) => missing.map(({ id }) => id)))
        : Effect.succeed([]),
  };
};
