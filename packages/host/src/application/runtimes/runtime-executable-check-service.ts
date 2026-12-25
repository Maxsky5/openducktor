import {
  type RuntimeExecutableCheck,
  type RuntimeExecutableCheckInput,
  type RuntimeExecutableCheckResult,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileValidationInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import {
  errorMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { RuntimeExecutableProbeLaunch } from "../../ports/runtime-executable-probe-port";
import type { RuntimeHealthPort } from "../../ports/runtime-health-port";
import { discoverToolFresh, type ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import type { RuntimeDefinitionsService } from "./runtime-definitions-service";
import {
  buildProfileNonSecretLaunch,
  validateRuntimeProfileLaunchFields,
} from "../../domain/runtimes/runtime-profile-launch-fields";

export type RuntimeExecutableCheckService = {
  check(
    input: RuntimeExecutableCheckInput,
  ): Effect.Effect<RuntimeExecutableCheck, HostOperationErrorAggregate>;
};

const invalidRow = (
  kind: RuntimeKind,
  path: string,
  cause: unknown,
  runtimeProfileId?: RuntimeProfileId,
): RuntimeExecutableCheckResult => {
  const row: RuntimeExecutableCheckResult = {
    kind,
    path,
    ok: false,
    version: null,
    error: errorMessage(cause),
  };
  if (runtimeProfileId) {
    row.runtimeProfileId = runtimeProfileId;
  }
  return row;
};

const checkHealth = (
  runtimeHealth: RuntimeHealthPort,
  kind: RuntimeKind,
  executablePath: string,
  options?: {
    readonly runtimeProfileId?: RuntimeProfileId | undefined;
    readonly launch?: RuntimeExecutableProbeLaunch | undefined;
  },
): Effect.Effect<RuntimeExecutableCheckResult> =>
  runtimeHealth.getRuntimeHealth(kind, executablePath, options?.launch).pipe(
    Effect.map((health) => {
      const row: RuntimeExecutableCheckResult = {
        kind,
        path: health.executablePath ?? executablePath,
        ok: health.ok,
        version: health.version,
        error: health.error ?? null,
      };
      if (options?.runtimeProfileId) {
        row.runtimeProfileId = options.runtimeProfileId;
      }
      return row;
    }),
  );

const checkProfileExecutable = ({
  profile,
  runtimeHealth,
  readEnv,
}: {
  profile: RuntimeProfileValidationInput;
  runtimeHealth: RuntimeHealthPort;
  readEnv: ReadEnvironment;
}): Effect.Effect<RuntimeExecutableCheckResult> => {
  const launchFieldError = validateRuntimeProfileLaunchFields({
    runtimeKind: profile.runtimeKind,
    environment: profile.environment,
    arguments: profile.arguments,
    label: profile.id || profile.runtimeKind,
  });
  if (launchFieldError) {
    return Effect.succeed(
      invalidRow(profile.runtimeKind, profile.executablePath, launchFieldError.message, profile.id),
    );
  }
  return readEnv.pipe(
    Effect.flatMap((baseEnv) => {
      const { env, arguments: launchArguments } = buildProfileNonSecretLaunch(baseEnv, profile);
      return checkHealth(runtimeHealth, profile.runtimeKind, profile.executablePath, {
        runtimeProfileId: profile.id,
        launch: { env, arguments: launchArguments },
      });
    }),
  );
};

const checkRuntimeExecutable = ({
  input,
  kind,
  runtimeHealth,
  toolDiscovery,
}: {
  input: RuntimeExecutableCheckInput;
  kind: RuntimeKind;
  runtimeHealth: RuntimeHealthPort;
  toolDiscovery: ToolDiscoveryPort;
}) =>
  Effect.gen(function* () {
    // The health probe validates a supplied path, so only discovery needs a first step.
    if (input.mode === "validate") {
      return yield* checkHealth(runtimeHealth, kind, input.paths?.[kind] ?? "");
    }
    const discovery = yield* Effect.result(discoverToolFresh(toolDiscovery, kind));
    if (discovery._tag === "Failure") {
      return invalidRow(kind, "", discovery.failure);
    }
    return yield* checkHealth(runtimeHealth, kind, discovery.success.path);
  });

export const createRuntimeExecutableCheckService = ({
  runtimeDefinitionsService,
  runtimeHealth,
  toolDiscovery,
  readEnv = Effect.sync(() => process.env),
}: {
  runtimeDefinitionsService: RuntimeDefinitionsService;
  runtimeHealth: RuntimeHealthPort;
  toolDiscovery: ToolDiscoveryPort;
  readEnv?: ReadEnvironment;
}): RuntimeExecutableCheckService => ({
  check(input) {
    return Effect.gen(function* () {
      if (input.mode === "validate" && input.profiles && input.profiles.length > 0) {
        const runtimes = yield* Effect.forEach(
          input.profiles,
          (profile) =>
            checkProfileExecutable({
              profile,
              runtimeHealth,
              readEnv,
            }),
          { concurrency: "unbounded" },
        );
        return { runtimes };
      }

      const definitions = yield* Effect.try({
        try: () => runtimeDefinitionsService.listRuntimeDefinitions(),
        catch: (cause) =>
          new HostOperationError({
            operation: "runtimeExecutables.listDefinitions",
            message: errorMessage(cause),
            cause,
          }),
      });
      const definitionsToCheck = definitions.filter(
        (definition) =>
          input.mode === "discover" ||
          (input.paths !== undefined && Object.hasOwn(input.paths, definition.kind)),
      );
      const runtimes = yield* Effect.forEach(
        definitionsToCheck,
        (definition) =>
          checkRuntimeExecutable({
            input,
            kind: definition.kind,
            runtimeHealth,
            toolDiscovery,
          }),
        // The runtimes are independent, so each kind runs its check at once.
        { concurrency: "unbounded" },
      );
      return { runtimes };
    });
  },
});
