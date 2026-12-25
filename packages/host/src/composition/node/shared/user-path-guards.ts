import type { PersistedGlobalConfigV2, RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RuntimeConfigInitializer } from "../../../application/runtimes/runtime-config-initializer";
import type { ModelCatalogPreviewReader } from "../../../application/runtimes/model-catalog-preview-service";
import { HostOperationError } from "../../../effect/host-errors";
import type { RunnerRuntimeAdmissionPort } from "../../../ports/runtime-admission-port";
import type { RuntimeRegistryPort, RuntimeStarterPort } from "../../../ports/runtime-registry-port";
import type { UserEnvironmentPort, UserPathError } from "../../../ports/user-environment-port";

/**
 * Waits for the user environment, then fails while it has no user PATH. The error message starts
 * with `prefix`, then gives the PATH error.
 */
const requireUserPath = (
  userEnvironment: UserEnvironmentPort,
  operation: string,
  prefix = "",
): Effect.Effect<void, HostOperationError<Pick<UserPathError, "reason" | "shell">>> =>
  userEnvironment.current.pipe(
    Effect.flatMap(({ error }) =>
      error
        ? Effect.fail(
            new HostOperationError({
              operation,
              message: `${prefix}${error.message}`,
              cause: error,
              details: { reason: error.reason, shell: error.shell },
            }),
          )
        : Effect.void,
    ),
  );

export const guardRuntimeStart = (
  starter: RuntimeStarterPort,
  userEnvironment: UserEnvironmentPort,
): RuntimeStarterPort => ({
  startRuntime(input) {
    return requireUserPath(
      userEnvironment,
      "runtime.resolveEnvironment",
      `Failed to start ${input.descriptor.kind} runtime because the user PATH is unavailable. `,
    ).pipe(Effect.andThen(starter.startRuntime(input)));
  },
});

/** Waits before a call that needs the ready runtime of a profile. */
type RuntimeStartWait = (runtimeProfileId: RuntimeProfileId) => Effect.Effect<void>;

/**
 * The runtimes start when the first login shell probe ends. A call during the probe waits for that
 * start. A later call does not wait, so it fails while its runtime starts.
 */
export const createRuntimeStartWait =
  (
    userEnvironment: Pick<UserEnvironmentPort, "current" | "isPending">,
    awaitLifecycle: RuntimeStartWait,
  ): RuntimeStartWait =>
  (runtimeProfileId) =>
    Effect.suspend(() =>
      userEnvironment.isPending()
        ? Effect.andThen(userEnvironment.current, awaitLifecycle(runtimeProfileId))
        : Effect.void,
    );

export const guardRuntimeRegistry = (
  registry: RuntimeRegistryPort,
  waitForStart: RuntimeStartWait,
): RuntimeRegistryPort => ({
  ...registry,
  requireReady: (runtimeProfileId) =>
    Effect.andThen(waitForStart(runtimeProfileId), registry.requireReady(runtimeProfileId)),
});

export const guardRuntimeAdmission = (
  admission: RunnerRuntimeAdmissionPort,
  waitForStart: RuntimeStartWait,
): RunnerRuntimeAdmissionPort => ({
  admit: (runtimeProfileId, effect) =>
    Effect.andThen(waitForStart(runtimeProfileId), admission.admit(runtimeProfileId, effect)),
  admitWithCancel: (runtimeProfileId, control) =>
    Effect.andThen(
      waitForStart(runtimeProfileId),
      admission.admitWithCancel(runtimeProfileId, control),
    ),
});

export const guardRuntimeConfigInitializer =
  (initialize: RuntimeConfigInitializer, userEnvironment: UserEnvironmentPort) =>
  (legacyConfig: PersistedGlobalConfigV2 | null) =>
    requireUserPath(userEnvironment, "runtimeConfig.resolveEnvironment").pipe(
      Effect.andThen(initialize(legacyConfig)),
    );

export const guardModelCatalogPreview =
  (
    readModels: ModelCatalogPreviewReader,
    userEnvironment: UserEnvironmentPort,
  ): ModelCatalogPreviewReader =>
  (input) =>
    requireUserPath(
      userEnvironment,
      "modelCatalogPreview.resolveEnvironment",
      `Cannot load ${input.runtimeKind} models because the user PATH is unavailable. `,
    ).pipe(Effect.andThen(readModels(input)));
