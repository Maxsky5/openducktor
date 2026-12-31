import type { RunOnRunner } from "../../ports/runner-registry-port";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey } from "@openducktor/core";
import { applyQueueFact } from "./queue-fact";
import type {
  RecoveredQueue,
  ClearedQueueEntry,
  PersistedQueueEntry,
  PersistedQueueState,
  SessionMessageQueueStorePort,
} from "../../ports/session-message-queue-store-port";
import type { TryGuard } from "../../ports/operation-guard-port";
import type { AgentMessageTarget, AgentSessionUserMessagePart } from "@openducktor/contracts";
import { Effect, Equal, Scope } from "effect";
import { errorMessage, type HostError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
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
  tryGuard: TryGuard;
  /** Tells how the last turn of a recovered session ended, when no live completion was seen. */
  checkRelease: (
    target: AgentMessageTarget,
  ) => Effect.Effect<"completed" | "unfinished" | "not_ready", HostError>;
  onRunner: RunOnRunner;
  ownsQueue: (target: AgentMessageTarget) => Effect.Effect<boolean, HostError>;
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
  const verifiedRoots = new Map<string, string>();
  const report = (failure: HostError) => Effect.sync(() => storage.onBackgroundFailure(failure));
  const guard = ({ runnerId, workspaceId, submissionId }: ClearedQueueEntry) =>
    storage.tryGuard(["queue", runnerId, workspaceId, submissionId]);
  const prune = (entry: ClearedQueueEntry, held = false) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (!held && !(yield* guard(entry))) return;
        const saved = yield* storage.store.attachmentParts(entry);
        yield* storage.onRunner(entry.runnerId, storage.attachments.prune(entry, saved));
      }),
    ).pipe(Effect.catch(report));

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
      Effect.scoped(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const scope = yield* Effect.scope;
            if (registry.find(queue.key) !== queue)
              return options?.onObsolete
                ? options.onObsolete()
                : yield* actionError("This message is no longer in the queue.");
            const filesOf = (submissionId: string): ClearedQueueEntry => ({
              runnerId: queue.target.runnerId,
              workspaceId: queue.target.sessionScope.workspaceId,
              submissionId,
            });
            const root = verifiedRoots.get(queue.key);
            const promote = !!root && !queue.durable;
            const before = promote ? { entries: [], pause: null } : savedState(queue);
            const draft = { ...queue, entries: queue.entries.map((entry) => ({ ...entry })) };
            // Entries whose attachment folder this change wrote to.
            const kept = new Set<string>();
            const keep: KeepAttachments = (entry, retainOnFailure = false) => {
              if (!queue.durable && !promote) return Effect.void;
              if (!hasAttachments(entry.content.parts)) return Effect.void;
              return Effect.gen(function* () {
                const ref = filesOf(entry.submissionId);
                if (!(yield* Scope.provide(guard(ref), scope)))
                  return yield* actionError(
                    "Another host is changing the files of this submission. Try again after it finishes.",
                  );
                kept.add(entry.submissionId);
                return yield* storage.attachments.keep(
                  { workspaceId: ref.workspaceId, submissionId: ref.submissionId },
                  entry.content.parts,
                );
              }).pipe(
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
            let committed = false;
            const commitMemory = () => {
              if (promote) queue.durable = true;
              queue.entries = draft.entries;
              queue.pause = draft.pause;
              committed = true;
              options?.onCommitted?.();
            };
            const value = yield* Effect.gen(function* () {
              if (promote) for (const entry of draft.entries) yield* keep(entry);
              const value = yield* apply(draft, keep);
              const write = {
                target: queue.target,
                before,
                after: savedState(draft),
                ...(root && { verifiedRootId: root }),
              };
              if (options?.commit) {
                if (!queue.durable || queue.target.sessionScope.kind !== "workflow")
                  return yield* actionError("Queued feedback requires a saved workflow session.");
                yield* options.commit(write, commitMemory);
                return value;
              }
              if (
                (queue.durable || promote) &&
                (options?.confirmWrite || !Equal.equals(before, write.after))
              )
                yield* storage.store.write(write);
              commitMemory();
              return value;
            }).pipe(
              Effect.onExit(() =>
                committed
                  ? Effect.void
                  : Effect.forEach(kept, (submissionId) => prune(filesOf(submissionId), true), {
                      discard: true,
                    }),
              ),
            );
            // Delete the files that no saved entry names anymore.
            for (const entry of before.entries) {
              if (!hasAttachments(entry.parts)) continue;
              const current = queue.entries.find(
                (candidate) => candidate.submissionId === entry.submissionId,
              );
              if (
                !current ||
                !hasAttachments(current.content.parts) ||
                kept.has(entry.submissionId)
              )
                yield* prune(filesOf(entry.submissionId), kept.has(entry.submissionId));
            }
            return value;
          }),
        ),
      ),
    );

  const restore = (queue: MessageQueue, { pause, entries }: PersistedQueueState) => {
    queue.pause = pause;
    queue.entries = entries.map((entry): QueueEntry => {
      const current = queue.entries.find((saved) => saved.submissionId === entry.submissionId);
      if (current && Equal.equals(savedEntry(current), entry)) return current;
      return {
        submissionId: entry.submissionId,
        state: entry.state,
        queuedAt: entry.queuedAt,
        content: { ...queue.target, submissionId: entry.submissionId, parts: entry.parts },
        ...(entry.error !== null && { error: entry.error }),
        ...(entry.unknownMessageId !== null && { unknownMessageId: entry.unknownMessageId }),
      };
    });
  };

  /** Take the session gate before the SQLite writer. Never contact a runner inside the transaction. */
  const reconcile = (
    fact: SessionFact,
    commit: (effect: Effect.Effect<void, HostError>) => Effect.Effect<unknown, HostError>,
  ) => {
    if (fact.kind === "session_activity") return commit(Effect.void).pipe(Effect.asVoid);
    const ref = fact.ref;
    return gate.run(
      agentSessionRefKey(ref),
      Effect.gen(function* () {
        const changed: RecoveredQueue[] = [];
        const removed: ClearedQueueEntry[] = [];
        const apply = Effect.gen(function* () {
          if (fact.kind === "turn_ended" && fact.outcome === "completed") return;
          const saved = yield* storage.store.read(ref);
          if (!saved) return;
          const { target, ...before } = saved;
          const after = applyQueueFact(before, fact);
          if (after === before) return;
          yield* storage.store.write({ target, before, after });
          changed.push({ target, ...after });
          for (const entry of before.entries) {
            if (!hasAttachments(entry.parts) || after.entries.includes(entry)) continue;
            removed.push({
              runnerId: ref.runnerId,
              workspaceId: ref.workspaceId,
              submissionId: entry.submissionId,
            });
          }
        });
        yield* commit(apply);
        for (const saved of changed) {
          const queue = registry.findFor(ref) ?? registry.hydrate(saved.target);
          restore(queue, saved);
          registry.publish(queue);
        }
        yield* Effect.forEach(removed, (entry) => prune(entry), { discard: true });
      }),
    );
  };

  const initialize = (recovered: (queue: MessageQueue) => void) =>
    Effect.gen(function* () {
      const saved = yield* storage.store.loadAndRecoverAll();
      for (const { target, entries, pause } of saved) {
        const queue = registry.hydrate(target);
        restore(queue, { entries, pause });
        recovered(queue);
      }
    });

  const verifyRunner = (runnerId: string) =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        registry.all().filter((queue) => queue.target.runnerId === runnerId),
        (queue) =>
          gate.run(
            queue.key,
            Effect.gen(function* () {
              if (registry.find(queue.key) !== queue) return;
              let changed = false;
              for (const entry of queue.entries) {
                if (!hasAttachments(entry.content.parts)) continue;
                const missing = yield* storage.attachments.verify(entry.content.parts);
                const ids = missing.map((item) => item.id);
                if (Equal.equals(ids, entry.unavailableAttachmentIds ?? [])) continue;
                if (ids.length) entry.unavailableAttachmentIds = ids;
                else delete entry.unavailableAttachmentIds;
                changed = true;
              }
              if (changed) registry.publish(queue);
            }),
          ),
        { discard: true },
      );
      const entries = yield* storage.attachments.list();
      yield* Effect.forEach(entries, (entry) => prune({ runnerId, ...entry }), { discard: true });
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
    withQueueGates: <A, E, R>(keys: string[], work: Effect.Effect<A, E, R>) =>
      [...new Set(keys)].sort().reduceRight((next, key) => gate.run(key, next), work),
    verifyChild: (key: string, ancestor: string) => {
      verifiedRoots.set(key, ancestor);
      const queue = registry.find(key);
      if (!queue || queue.durable) return Effect.void;
      return mutate(queue, () => Effect.void).pipe(
        Effect.tap(() => Effect.sync(() => registry.publish(queue))),
        Effect.asVoid,
      );
    },
    forgetChild: (key: string) => verifiedRoots.delete(key),
    mutateObserved: <A>(queue: MessageQueue, apply: (draft: MessageQueue) => Effect.Effect<A>) =>
      mutate<A | undefined, never>(queue, apply, { onObsolete: () => undefined }).pipe(
        Effect.catch((failure) => holdAfterWriteFailure(queue, failure)),
      ),
    holdAfterWriteFailure,
    initialize,
    verifyRunner,
    reconcile,
    /** Deletes the attachment folders of entries whose queues their owner deleted. */
    removeEntries: (entries: readonly ClearedQueueEntry[]) =>
      Effect.forEach(entries, (entry) => prune(entry), { discard: true }),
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
