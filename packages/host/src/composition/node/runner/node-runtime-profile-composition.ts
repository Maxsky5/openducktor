import type { HeadlessSecrets } from "../../../infrastructure/security/headless-secret-store";
import { createRuntimeProfileDirectoryCheck } from "../../../adapters/runtimes/runtime-profile-directory-check";
import { createRuntimeProfileSecretStore } from "../../../adapters/runtimes/runtime-profile-secret-store";
import type { RuntimeProfileStorePort } from "../../../ports/runtime-profile-store-port";
import { createRuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";

export type NodeRuntimeProfileSource = {
  profileStore: RuntimeProfileStorePort;
  configRoot: string;
};

/** The runtime profiles of the runner: its runner store and the secrets of its machine. */
export const createNodeRuntimeProfileService = ({
  profileStore,
  configRoot,
  headless,
  readEnv,
}: NodeRuntimeProfileSource & {
  headless?: HeadlessSecrets | undefined;
  readEnv: () => NodeJS.ProcessEnv;
}) =>
  createRuntimeProfileService({
    profileStore,
    secretStore: createRuntimeProfileSecretStore({ configDir: configRoot, headless }),
    readEnv,
    checkDirectory: createRuntimeProfileDirectoryCheck(),
  });
