import type { ReadEnvironment } from "../../../ports/user-environment-port";
import { createRuntimeProfileDirectoryCheck } from "../../../adapters/runtimes/runtime-profile-directory-check";
import { createRuntimeProfileSecretStore } from "../../../adapters/runtimes/runtime-profile-secret-store";
import type { SqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteRuntimeProfileStore } from "../../../adapters/sqlite/runner-store/sqlite-runtime-profiles-store";
import { createRuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";

/** The runtime profiles of the embedded runner: its runner store and the secrets of its machine. */
export const createNodeRuntimeProfileService = ({
  runnerStore,
  configRoot,
  readEnv,
}: {
  runnerStore: Pick<SqliteRunnerStoreManager, "withRunnerStore">;
  configRoot: string;
  readEnv: ReadEnvironment;
}) =>
  createRuntimeProfileService({
    profileStore: createSqliteRuntimeProfileStore({ runnerStore }),
    secretStore: createRuntimeProfileSecretStore({ configDir: configRoot }),
    readEnv,
    checkDirectory: createRuntimeProfileDirectoryCheck(),
  });
