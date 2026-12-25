import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeProfileSettings } from "@openducktor/contracts";
import { Effect } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import { setEnvironmentVariable } from "../../domain/runtimes/child-process-environment";
import {
  buildProfileNonSecretLaunch,
  type RuntimeProfileLaunchSettings,
} from "../../domain/runtimes/runtime-profile-launch-fields";
import { createSecretRedactor } from "../../domain/runtimes/secret-redaction";
import { HostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { RuntimeProfileSecretStorePort } from "../../ports/runtime-profile-secret-store-port";

export type { RuntimeProfileLaunchSettings };

export const resolveRuntimeProfileLaunchSettings = ({
  profile,
  includeSecrets,
  readEnv,
  secretStore,
}: {
  readonly profile: RuntimeProfileSettings;
  readonly includeSecrets: boolean;
  readonly readEnv: ReadEnvironment;
  readonly secretStore: RuntimeProfileSecretStorePort;
}): Effect.Effect<RuntimeProfileLaunchSettings, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const baseLaunch = buildProfileNonSecretLaunch(yield* readEnv, profile);
    const env = { ...baseLaunch.env };
    const secretVariables = profile.environment.filter((entry) => entry.secret);
    const resolvedSecrets: Record<string, string> = {};

    if (includeSecrets && secretVariables.length > 0) {
      const harnessLabel = RUNTIME_DESCRIPTORS_BY_KIND[profile.runtimeKind].label;
      const secretReadError = (
        variableName: string,
        message: string,
        cause?: HostOperationErrorAggregate,
      ) =>
        new HostOperationError({
          operation: "runtimeProfiles.readSecrets",
          message,
          cause,
          details: {
            runtimeProfileId: profile.id,
            runtimeKind: profile.runtimeKind,
            variableName,
          },
        });
      const firstSecretName = secretVariables[0]!.name;
      const storedSecrets = yield* secretStore
        .read(profile.id)
        .pipe(
          Effect.mapError((cause) =>
            secretReadError(
              firstSecretName,
              `Cannot read secret environment variable "${firstSecretName}" for runtime profile "${profile.name}" (${harnessLabel}). Set the variable again in Settings > Agent runtimes.`,
              cause,
            ),
          ),
        );

      for (const entry of secretVariables) {
        if (!storedSecrets || !Object.hasOwn(storedSecrets, entry.name)) {
          return yield* secretReadError(
            entry.name,
            `Secret environment variable "${entry.name}" for runtime profile "${profile.name}" (${harnessLabel}) could not be read from the OS secure store. Set the variable again in Settings > Agent runtimes.`,
          );
        }
        const value = storedSecrets[entry.name]!;
        setEnvironmentVariable(env, entry.name, value);
        resolvedSecrets[entry.name] = value;
      }
    }

    return {
      profile,
      env,
      arguments: baseLaunch.arguments,
      loginFolder: baseLaunch.loginFolder,
      redact: createSecretRedactor(resolvedSecrets),
    };
  });
