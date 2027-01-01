import {
  type AgentModelDefault,
  type JsonValue,
  jsonValuesEqual,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import type { ServerConfig } from "../../ports/settings-config-port";
import { Effect } from "effect";
import {
  errorMessage,
  HostInvariantError,
  HostValidationError,
  type HostOperationErrorAggregate,
  type HostValidationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";

export const settingsWriteOperation = "hostSettings.write";

export type HostSettingsChanges = {
  changed: boolean;
  /** True when a workspace was added or removed. */
  membershipChanged: boolean;
};

/** Writes one settings group. Without current settings, the group is new. */
export type HostSettingsWriter = (
  session: HostDatabaseSession,
  current: ServerConfig | null,
  next: ServerConfig,
) => Effect.Effect<HostSettingsChanges, HostOperationErrorAggregate | HostValidationErrorAggregate>;

export const settingsGroupChanged = (changed: boolean): HostSettingsChanges => ({
  changed,
  membershipChanged: false,
});

// Settings have at most 10 columns per row; 99 rows stay below the conservative 999-bind limit.
const SETTINGS_ROWS_PER_BATCH = 99;
export function* settingsRowBatches<Row>(rows: Row[]): Generator<Row[]> {
  for (let index = 0; index < rows.length; index += SETTINGS_ROWS_PER_BATCH)
    yield rows.slice(index, index + SETTINGS_ROWS_PER_BATCH);
}

/** Keeps the errors that tell the user what to do. Any other failure names its operation. */
export const hostSettingsError = (operation: string) => (cause: unknown) =>
  cause instanceof HostValidationError || cause instanceof HostInvariantError
    ? cause
    : toHostOperationError(cause, operation);

/** The columns of a saved default model. */
export const modelDefaultColumns = (model: AgentModelDefault) => ({
  runtimeKind: model.runtimeKind,
  runtimeProfileId: resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId),
  providerId: model.providerId,
  modelId: model.modelId,
  variant: model.variant ?? null,
  profileId: model.profileId ?? null,
  speed: model.speed ?? null,
});

export const validateHostSettings = <A>(read: () => A, context: string) =>
  Effect.try({
    try: read,
    catch: (cause) =>
      new HostValidationError({
        message: `Invalid host database settings for ${context}. Restore a valid database or correct this record: ${errorMessage(cause)}`,
        cause,
      }),
  });

export const settingsKeyChanges = <Value extends JsonValue>(
  current: Partial<Record<string, Value>> | undefined,
  next: Partial<Record<string, Value>>,
) => {
  const changed: [string, Value][] = [];
  for (const [key, value] of Object.entries(next))
    if (value !== undefined && !jsonValuesEqual(current?.[key], value)) changed.push([key, value]);
  const removed = Object.entries(current ?? {}).flatMap(([key, value]) =>
    value !== undefined && (!Object.hasOwn(next, key) || next[key] === undefined) ? [key] : [],
  );
  return { changed, removed };
};
