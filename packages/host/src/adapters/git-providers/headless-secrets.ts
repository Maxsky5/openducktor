import { Effect } from "effect";
import { openHeadlessSecrets } from "../../infrastructure/security/os-secure-store";
import { azureCredentialAccounts } from "./azure-devops/protected-storage";
import { GITLAB_SERVICE } from "./gitlab/secret-store";

export const openGitProviderSecrets = (
  configRoot: string,
  secretKeyFile: string | undefined,
  gitlabAccounts: Effect.Effect<readonly { accountName: string }[], Error>,
) =>
  openHeadlessSecrets(configRoot, secretKeyFile, async () => {
    const rows = await Effect.runPromise(gitlabAccounts);
    return [
      ...rows.map((row) => ({ serviceName: GITLAB_SERVICE, ...row })),
      ...(await azureCredentialAccounts(configRoot)),
    ];
  });
