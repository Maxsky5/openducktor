import path from "node:path";
import type { RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type {
  RuntimeProfileSecretMap,
  RuntimeProfileSecretStorePort,
} from "../../ports/runtime-profile-secret-store-port";
import { openOsSecurePersistence } from "../../infrastructure/security/os-secure-store";

const SERVICE_NAME = "OpenDucktor Runtime Profiles";

const secretMapSchema = z.record(z.string().min(1), z.string());

const decodeRuntimeProfileSecrets = (
  payload: string,
): Effect.Effect<RuntimeProfileSecretMap, HostOperationError> =>
  Effect.try({
    try: () => secretMapSchema.parse(JSON.parse(payload)),
    catch: (cause) =>
      new HostOperationError({
        operation: "runtimeProfiles.secretStore.decode",
        message:
          "The saved runtime profile secrets are unreadable. Set the secret variables again.",
        cause,
      }),
  });

export const createRuntimeProfileSecretStore = ({
  configDir,
}: {
  configDir: string;
}): RuntimeProfileSecretStorePort => {
  const directory = path.join(configDir, "credentials", "runtime-profiles");
  const open = (profileId: RuntimeProfileId) =>
    Effect.tryPromise({
      try: () =>
        openOsSecurePersistence({
          cachePath: path.join(directory, `${profileId}.cache`),
          serviceName: SERVICE_NAME,
          accountName: profileId,
          providerLabel: "Runtime Profiles",
        }),
      catch: (cause) =>
        toHostOperationError(cause, "runtimeProfiles.secretStore.open", {
          message:
            "The operating system secure credential store is unavailable. Secret environment variables cannot be saved or read without it.",
        }),
    });

  const withStore = <Value>(
    profileId: RuntimeProfileId,
    operation: string,
    run: (store: Awaited<ReturnType<typeof openOsSecurePersistence>>) => Promise<Value>,
  ) =>
    open(profileId).pipe(
      Effect.flatMap((store) =>
        Effect.tryPromise({
          try: () => run(store),
          catch: (cause) => toHostOperationError(cause, operation),
        }),
      ),
    );

  const snapshot = (profileId: RuntimeProfileId) =>
    withStore(profileId, "runtimeProfiles.secretStore.read", (store) => store.load());

  const write = (profileId: RuntimeProfileId, payload: string) =>
    withStore(profileId, "runtimeProfiles.secretStore.save", (store) => store.save(payload));

  const remove = (profileId: RuntimeProfileId) =>
    withStore(profileId, "runtimeProfiles.secretStore.delete", (store) => store.delete());

  return {
    read: (profileId) =>
      snapshot(profileId).pipe(
        Effect.flatMap((payload) =>
          payload === null ? Effect.succeed(null) : decodeRuntimeProfileSecrets(payload),
        ),
      ),
    save: (profileId, secrets) => write(profileId, JSON.stringify(secrets)),
    delete: remove,
    snapshot,
    restore: (profileId, payload) =>
      payload === null ? remove(profileId) : write(profileId, payload),
  };
};
