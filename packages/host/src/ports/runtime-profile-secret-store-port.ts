import type { RuntimeProfileId } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../effect/host-errors";

export type RuntimeProfileSecretMap = Readonly<Record<string, string>>;

/** One OS secure store record per runtime profile, keyed by profile ID. No plain file fallback. */
export type RuntimeProfileSecretStorePort = {
  read(
    profileId: RuntimeProfileId,
  ): Effect.Effect<RuntimeProfileSecretMap | null, HostOperationErrorAggregate>;
  save(
    profileId: RuntimeProfileId,
    secrets: RuntimeProfileSecretMap,
  ): Effect.Effect<void, HostOperationErrorAggregate>;
  delete(profileId: RuntimeProfileId): Effect.Effect<void, HostOperationErrorAggregate>;
  /** Raw stored payload so a rollback works even if a previous record did not decode. */
  snapshot(profileId: RuntimeProfileId): Effect.Effect<string | null, HostOperationErrorAggregate>;
  /** Restores a snapshot; null deletes the record. */
  restore(
    profileId: RuntimeProfileId,
    snapshot: string | null,
  ): Effect.Effect<void, HostOperationErrorAggregate>;
};
