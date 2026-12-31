import { setEnvironmentVariable } from "../../domain/runtimes/child-process-environment";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";

const LOCAL_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

/**
 * Builds the environment of the `agy` processes of a profile.
 *
 * The Antigravity CLI mirrors keyring tokens to a file, and a sign-in over SSH saves the token in
 * that file only. The host is a background process with no SSH session. These variables force the
 * file token storage that `agy` uses over SSH: `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` on current
 * versions, and the ACP hint plus an SSH marker on older 1.5 versions.
 */
export const withAntigravityProcessEnvironment = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const next = withoutOpenDucktorMcpEnvironment(env);
  setEnvironmentVariable(next, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
  setEnvironmentVariable(next, "AGY_ACP_FORCE_FILE_STORAGE", "1");
  const sshConnection = next.SSH_CONNECTION?.trim();
  setEnvironmentVariable(next, "SSH_CONNECTION", sshConnection || LOCAL_SSH_CONNECTION);
  return next;
};
