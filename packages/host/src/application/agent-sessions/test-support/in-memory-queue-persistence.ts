import { Effect } from "effect";
import type { QueuePersistenceDependencies } from "../agent-message-queue-persistence";

/** Queue persistence that keeps nothing, for tests that do not check saved queues. */
export const inMemoryQueuePersistence = (
  overrides: Partial<QueuePersistenceDependencies> = {},
): QueuePersistenceDependencies => ({
  tryGuard: () => Effect.succeed(true),
  checkRelease: () => Effect.succeed({ kind: "explicit" }),
  onRunner: (_id, effect) => effect,
  store: {
    read: () => Effect.succeed(null),
    commitReceipt: (_receipt, write) => write,
    claim: () => Effect.succeed(true),
    attachmentParts: () => Effect.succeed([]),
    loadAndRecoverAll: () => Effect.succeed([]),
    write: () => Effect.void,
  },
  attachments: {
    keep: (_entry, parts) => Effect.succeed([...parts]),
    verify: () => Effect.succeed([]),
    materialize: (parts) => Effect.succeed(parts),
    prune: () => Effect.void,
    removeWorkspace: () => Effect.void,
    list: () => Effect.succeed([]),
    sweep: () => Effect.void,
  },
  ownsQueue: () => Effect.succeed(true),
  onBackgroundFailure: () => {},
  ...overrides,
});
