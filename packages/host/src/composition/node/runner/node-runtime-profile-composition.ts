import type { HeadlessSecrets } from "../../../infrastructure/security/headless-secret-store";
import { createRuntimeProfileDirectoryCheck } from "../../../adapters/runtimes/runtime-profile-directory-check";
import { createRuntimeProfileSecretStore } from "../../../adapters/runtimes/runtime-profile-secret-store";
import type { SqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteRuntimeProfileStore } from "../../../adapters/sqlite/runner-store/sqlite-runtime-profiles-store";
import { createRuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";

/** The runtime profiles of the runner: its runner store and the secrets of its machine. */
export const createNodeRuntimeProfileService = ({
  runnerStore,
  configRoot,
  headless,
  readEnv,
}: {
  runnerStore: Pick<SqliteRunnerStoreManager, "withRunnerStore">;
  configRoot: string;
  headless?: HeadlessSecrets | undefined;
  readEnv: () => NodeJS.ProcessEnv;
}) =>
  createRuntimeProfileService({
    profileStore: createSqliteRuntimeProfileStore({ runnerStore }),
    secretStore: createRuntimeProfileSecretStore({ configDir: configRoot, headless }),
    readEnv,
    checkDirectory: createRuntimeProfileDirectoryCheck(),
  });
