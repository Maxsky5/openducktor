import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeProfileId } from "@openducktor/contracts";
import {
  RuntimeLifecycleBusyError,
  RuntimeSettingsError,
  RuntimeShutdownError,
  RuntimeUnavailableError,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../effect/host-errors";
import type { RuntimeUnavailableDetails } from "../../ports/runtime-admission-port";
import type { StoredRuntimeProfile } from "../../ports/runtime-profile-store-port";

const UNAVAILABLE_OPERATIONS = {
  admit: "runtime.admit",
  require_ready: "runtime.requireReady",
  probe_session: "runtime.probeSession",
} satisfies Record<RuntimeUnavailableError["operation"], string>;

const toHostUnavailableError = (error: RuntimeUnavailableError) =>
  error.state === "removed" && error.profileName
    ? runtimeProfileRemovedError({
        operation: UNAVAILABLE_OPERATIONS[error.operation],
        runtimeKind: error.runtimeKind,
        runtimeProfileId: error.runtimeProfileId,
        profileName: error.profileName,
      })
    : new HostResourceError<RuntimeUnavailableDetails>({
        resource: "agent_runtime",
        operation: UNAVAILABLE_OPERATIONS[error.operation],
        message: error.message,
        details: {
          runtimeKind: error.runtimeKind,
          runtimeProfileId: error.runtimeProfileId,
          state: error.state,
          nextAction: error.nextAction,
        },
      });

const REMOVED_PROFILE_NEXT_ACTION = "Select another runtime profile in Settings > Agent runtimes.";
const DISABLED_PROFILE_NEXT_ACTION =
  "Enable it in Settings > Agent runtimes or choose another runtime profile.";

export const runtimeProfileRemovedError = ({
  operation,
  runtimeKind,
  runtimeProfileId,
  profileName,
}: {
  readonly operation: string;
  readonly runtimeKind: StoredRuntimeProfile["runtimeKind"] | null;
  readonly runtimeProfileId: RuntimeProfileId;
  readonly profileName?: string | undefined;
}): HostResourceError<RuntimeUnavailableDetails> => {
  const harnessSuffix = runtimeKind ? ` (${RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label})` : "";
  return new HostResourceError<RuntimeUnavailableDetails>({
    resource: "agent_runtime",
    operation,
    message: profileName
      ? `Runtime profile "${profileName}"${harnessSuffix} was removed. ${REMOVED_PROFILE_NEXT_ACTION}`
      : `Runtime profile "${runtimeProfileId}" was not found. ${REMOVED_PROFILE_NEXT_ACTION}`,
    details: {
      runtimeKind,
      runtimeProfileId,
      state: "removed",
      nextAction: REMOVED_PROFILE_NEXT_ACTION,
    },
  });
};

export const runtimeProfileDisabledError = ({
  operation,
  runtimeKind,
  runtimeProfileId,
  profileName,
}: {
  readonly operation: string;
  readonly runtimeKind: StoredRuntimeProfile["runtimeKind"];
  readonly runtimeProfileId: RuntimeProfileId;
  readonly profileName: string;
}): HostResourceError<RuntimeUnavailableDetails> =>
  new HostResourceError<RuntimeUnavailableDetails>({
    resource: "agent_runtime",
    operation,
    message: `Runtime profile "${profileName}" (${RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label}) is disabled. ${DISABLED_PROFILE_NEXT_ACTION}`,
    details: {
      runtimeKind,
      runtimeProfileId,
      state: "disabled",
      nextAction: DISABLED_PROFILE_NEXT_ACTION,
    },
  });

const toHostBusyError = (error: RuntimeLifecycleBusyError) =>
  error.runtimeProfileId === null
    ? new HostResourceError({
        resource: "agent_runtime",
        operation: "runtime.reserve",
        message: error.message,
      })
    : new HostResourceError<{ runtimeKind: string | null; runtimeProfileId: string }>({
        resource: "agent_runtime",
        operation: "runtime.reserve",
        message: error.message,
        details: {
          runtimeKind: error.runtimeKind,
          runtimeProfileId: error.runtimeProfileId,
        },
      });

const toHostSettingsError = (error: RuntimeSettingsError) =>
  new HostValidationError({ field: error.field, message: error.message, cause: error.cause });

const toHostShutdownError = (error: RuntimeShutdownError) =>
  new HostOperationError({
    operation: "runtimeRegistry.stopAllRuntimes",
    message: error.message,
    details: { failures: [...error.failures] },
  });

/*
 * Each mapper turns one runtime orchestration error into the host error that host callers and
 * the frontend already handle. Other errors pass through unchanged.
 */

export const mapRuntimeUnavailable = <A, E, R>(
  effect: Effect.Effect<A, E | RuntimeUnavailableError, R>,
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is RuntimeUnavailableError => error instanceof RuntimeUnavailableError,
      (error) => Effect.fail(toHostUnavailableError(error)),
    ),
  );

export const mapRuntimeBusy = <A, E, R>(
  effect: Effect.Effect<A, E | RuntimeLifecycleBusyError, R>,
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is RuntimeLifecycleBusyError => error instanceof RuntimeLifecycleBusyError,
      (error) => Effect.fail(toHostBusyError(error)),
    ),
  );

export const mapRuntimeSettings = <A, E, R>(
  effect: Effect.Effect<A, E | RuntimeSettingsError, R>,
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is RuntimeSettingsError => error instanceof RuntimeSettingsError,
      (error) => Effect.fail(toHostSettingsError(error)),
    ),
  );

export const mapRuntimeShutdown = <A, E, R>(
  effect: Effect.Effect<A, E | RuntimeShutdownError, R>,
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is RuntimeShutdownError => error instanceof RuntimeShutdownError,
      (error) => Effect.fail(toHostShutdownError(error)),
    ),
  );
