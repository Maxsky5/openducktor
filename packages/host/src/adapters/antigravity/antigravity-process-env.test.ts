import { describe, expect, test } from "bun:test";
import { withAntigravityProcessEnvironment } from "./antigravity-process-env";

describe("withAntigravityProcessEnvironment", () => {
  test("forces file token storage, removes the host MCP binding, and keeps other values", () => {
    expect(
      withAntigravityProcessEnvironment({
        AGY_ACP_FORCE_FILE_STORAGE: "0",
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0",
        ODT_HOST_TOKEN: "token",
        ODT_RUNTIME_SESSION_ID: "session-1",
        ODT_WORKSPACE_ID: "workspace-1",
        PATH: "/usr/bin",
      }),
    ).toEqual({
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      PATH: "/usr/bin",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
    });
  });

  test("keeps an existing SSH connection marker", () => {
    expect(
      withAntigravityProcessEnvironment({
        SSH_CONNECTION: "192.0.2.1 1234 192.0.2.2 22",
      }).SSH_CONNECTION,
    ).toBe("192.0.2.1 1234 192.0.2.2 22");
  });
});
