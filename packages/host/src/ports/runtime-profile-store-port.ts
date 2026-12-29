import type { RuntimeKind, RuntimeProfileId, RuntimeProfileSettings } from "@openducktor/contracts";
import type { Effect } from "effect";
import type {
  HostOperationErrorAggregate,
  HostValidationErrorAggregate,
} from "../effect/host-errors";

export type RuntimeProfileStoreError = HostOperationErrorAggregate | HostValidationErrorAggregate;

export type StoredRuntimeProfile = RuntimeProfileSettings & {
  readonly createdAt: number;
  readonly removedAt: number | null;
  readonly removed: boolean;
};

export const stripStoredRuntimeProfile = (
  profile: StoredRuntimeProfile,
): RuntimeProfileSettings => ({
  id: profile.id,
  runtimeKind: profile.runtimeKind,
  name: profile.name,
  enabled: profile.enabled,
  executablePath: profile.executablePath,
  loginFolder: profile.loginFolder,
  arguments: [...profile.arguments],
  ...(profile.disabledModels?.length && {
    disabledModels: structuredClone(profile.disabledModels),
  }),
  environment: profile.environment.map((entry) => ({ ...entry })),
});

export type RuntimeProfileDbWritePlan = {
  readonly create: readonly (RuntimeProfileSettings & { readonly createdAt: number })[];
  readonly update: readonly RuntimeProfileSettings[];
  readonly remove: readonly { readonly id: RuntimeProfileId; readonly removedAt: number }[];
};

export type RemovedRuntimeProfileSummary = {
  readonly id: RuntimeProfileId;
  readonly runtimeKind: RuntimeKind;
  readonly name: string;
};

/** The runtime profiles of a runner, in its runner store. */
export type RuntimeProfileStorePort = {
  /** The profiles that the user did not remove. */
  list(): Effect.Effect<StoredRuntimeProfile[], RuntimeProfileStoreError>;
  listRemovedSummaries(): Effect.Effect<RemovedRuntimeProfileSummary[], RuntimeProfileStoreError>;
  getById(
    id: RuntimeProfileId,
  ): Effect.Effect<StoredRuntimeProfile | null, RuntimeProfileStoreError>;
};

/** The saved sessions of the server that name a runtime profile. */
export type RuntimeProfileSessionsPort = {
  countSavedSessions(
    profileIds: readonly RuntimeProfileId[],
  ): Effect.Effect<Record<RuntimeProfileId, number>, RuntimeProfileStoreError>;
  findSessionProfileId(input: {
    runtimeKind: RuntimeKind;
    externalSessionId: string;
    workingDirectory?: string | undefined;
  }): Effect.Effect<RuntimeProfileId | null, RuntimeProfileStoreError>;
};
