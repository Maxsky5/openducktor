import { createSecretRedactor, redactError } from "../../../domain/runtimes/secret-redaction";
import { join } from "node:path";
import { runnerIdSchema, runnerSecretSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import type { SqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { runtimeProfiles } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-schema";
import {
  configDirNamespace,
  PROFILE_SERVICE,
} from "../../../adapters/runtimes/runtime-profile-secret-store";
import { HostOperationError, toHostOperationError } from "../../../effect/host-errors";
import {
  openHeadlessSecrets,
  openOsSecurePersistence,
} from "../../../infrastructure/security/os-secure-store";

export const openRunnerCredentials = (
  root: string,
  store: SqliteRunnerStoreManager,
  serverId: string,
  secretKeyFile?: string,
  openPersistence = openOsSecurePersistence,
) =>
  Effect.gen(function* () {
    const runnerId = yield* store.runnerId();
    if (!runnerIdSchema.safeParse(runnerId).success || !runnerIdSchema.safeParse(serverId).success)
      return yield* new HostOperationError({
        operation: "runner.credentials",
        message: "The server or runner ID is invalid. Restore the original runner store.",
      });
    const account = { serviceName: "OpenDucktor Runner", accountName: `${serverId}/${runnerId}` };
    const headless = yield* openHeadlessSecrets(root, secretKeyFile, async () => {
      const profiles = await Effect.runPromise(
        store.withRunnerStore("credentials.profiles", (session) =>
          session.execute(
            (db) => db.select({ id: runtimeProfiles.id }).from(runtimeProfiles),
            "credentials.profiles",
          ),
        ),
      );
      return [
        account,
        ...profiles.map(({ id }) => ({
          serviceName: PROFILE_SERVICE,
          accountName: `${configDirNamespace(root)}:${id}`,
        })),
      ];
    });
    const persistence = yield* Effect.tryPromise({
      try: () =>
        openPersistence({
          ...account,
          configDir: root,
          headless,
          cachePath: join(root, "credentials", "runner", serverId, runnerId + ".cache"),
          providerLabel: "Runner",
        }),
      catch: (cause) => toHostOperationError(cause, "runner.credential.open"),
    });
    const read = Effect.tryPromise({
      try: () => persistence.load(),
      catch: (cause) => toHostOperationError(cause, "runner.credential.read"),
    });
    const load = () =>
      read.pipe(
        Effect.flatMap((value) => {
          const parsed = runnerSecretSchema.safeParse(value);
          if (!parsed.success)
            return Effect.fail(
              new HostOperationError({
                operation: "runner.credential.read",
                message: `Restore the saved credential for runner ${runnerId} or revoke this runner and use a token for the same ID.`,
              }),
            );
          return Effect.succeed(parsed.data);
        }),
      );
    const save = (value: string) =>
      Effect.tryPromise({
        try: () => persistence.save(value),
        catch: (cause) => {
          const error = redactError(cause, createSecretRedactor({ credential: value }));
          return new HostOperationError({
            operation: "runner.credential.save",
            message: `Could not save the runner credential. ${error.message}`,
            cause: error,
          });
        },
      });
    /** Prove store access before a one-use token is spent. A first registration has no value yet. */
    const checkAccess = () => Effect.asVoid(read);
    return { headless, load, save, checkAccess };
  });
