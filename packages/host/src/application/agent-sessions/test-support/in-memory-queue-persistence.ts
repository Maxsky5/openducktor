import { Effect } from "effect";
import type { QueuePersistenceDependencies } from "../agent-message-queue-persistence";

/** Queue persistence that keeps nothing, for tests that do not check saved queues. */
export const inMemoryQueuePersistence = (
  overrides: Partial<QueuePersistenceDependencies> = {},
): QueuePersistenceDependencies => ({
  store: { loadAndRecoverAll: () => Effect.succeed([]), write: () => Effect.void },
  attachments: {
    keep: (_entry, parts) => Effect.succeed([...parts]),
    verify: () => Effect.succeed([]),
    materialize: (parts) => Effect.succeed(parts),
    prune: () => Effect.void,
    removeWorkspace: () => Effect.void,
    sweep: () => Effect.void,
  },
  ownsQueue: () => Effect.succeed(true),
  canonicalizeRepoPath: Effect.succeed,
  onBackgroundFailure: () => {},
  ...overrides,
});
