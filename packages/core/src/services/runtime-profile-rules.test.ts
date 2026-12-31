import { describe, expect, test } from "bun:test";
import type { RuntimeKind } from "@openducktor/contracts";
import {
  validateRuntimeProfileArguments,
  validateRuntimeProfileArgumentsIssues,
  validateRuntimeProfileEnvironment,
  validateRuntimeProfileEnvironmentIssues,
  validateRuntimeProfileVariableNameIssue,
} from "./runtime-profile-rules";

describe("runtime-profile-rules", () => {
  test.each<[RuntimeKind, string, string | null]>([
    ["codex", "OPENAI_BASE_URL", null],
    ["codex", "1BAD", "1BAD"],
    ["codex", "CODEX_HOME", "login folder field"],
    ["codex", "codex_home", "login folder field"],
    ["claude", "CLAUDE_CONFIG_DIR", "login folder field"],
    ["claude", "claude_config_dir", "login folder field"],
    ["opencode", "CODEX_HOME", "CODEX_HOME"],
    ["opencode", "XDG_DATA_HOME", "XDG_DATA_HOME"],
    ["opencode", "opencode_server_password", "reserved"],
    ["opencode", "ODT_HOST_URL", "ODT_HOST_URL"],
    ["claude", "odt_allowed_tools", "reserved"],
    ["codex", "CODEX_MANAGED_FOO", "CODEX_MANAGED_FOO"],
    ["antigravity", "AGY_ACP_FORCE_FILE_STORAGE", "AGY_ACP_FORCE_FILE_STORAGE"],
    ["antigravity", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"],
    ["antigravity", "agy_cli_force_file_token_storage", "agy_cli_force_file_token_storage"],
  ])("validates %s variable %s", (kind, name, expectedError) => {
    const error =
      validateRuntimeProfileVariableNameIssue(kind, name, "Work")?.summaryMessage ?? null;
    if (expectedError === null) expect(error).toBeNull();
    else expect(error).toContain(expectedError);
  });

  test("returns prefixless inlineMessage and profile-prefixed summaryMessage for variable names", () => {
    expect(validateRuntimeProfileVariableNameIssue("codex", "1BAD", "Work")).toEqual({
      inlineMessage:
        "Variable names must start with a letter or _ and contain only letters, digits, and _.",
      summaryMessage:
        'Runtime profile "Work" has an invalid variable name "1BAD". Variable names must start with a letter or _ and contain only letters, digits, and _.',
    });
    expect(validateRuntimeProfileVariableNameIssue("codex", "CODEX_HOME", "Work")).toEqual({
      inlineMessage:
        'Cannot set "CODEX_HOME" as an environment variable. Use the login folder field instead.',
      summaryMessage:
        'Runtime profile "Work" cannot set "CODEX_HOME" as an environment variable. Use the login folder field instead.',
    });
    expect(validateRuntimeProfileVariableNameIssue("opencode", "XDG_DATA_HOME")).toEqual({
      inlineMessage: 'Cannot set reserved environment variable "XDG_DATA_HOME".',
      summaryMessage: 'Runtime profile cannot set reserved environment variable "XDG_DATA_HOME".',
    });
  });

  test("rejects duplicate environment variable names case-insensitively and reports every row issue", () => {
    expect(
      validateRuntimeProfileEnvironment(
        "claude",
        [{ name: "API_KEY" }, { name: "api_key" }],
        "Work",
      ),
    ).toContain("duplicate");

    expect(
      validateRuntimeProfileEnvironmentIssues(
        "codex",
        [{ name: "API_KEY" }, { name: "1BAD" }, { name: "api_key" }, { name: "CODEX_HOME" }],
        "Work",
      ),
    ).toEqual([
      {
        index: 1,
        name: "1BAD",
        inlineMessage:
          "Variable names must start with a letter or _ and contain only letters, digits, and _.",
        summaryMessage:
          'Runtime profile "Work" has an invalid variable name "1BAD". Variable names must start with a letter or _ and contain only letters, digits, and _.',
      },
      {
        index: 2,
        name: "api_key",
        inlineMessage: 'Variable "api_key" is already defined on this profile.',
        summaryMessage: 'Runtime profile "Work" defines duplicate environment variable "api_key".',
      },
      {
        index: 3,
        name: "CODEX_HOME",
        inlineMessage:
          'Cannot set "CODEX_HOME" as an environment variable. Use the login folder field instead.',
        summaryMessage:
          'Runtime profile "Work" cannot set "CODEX_HOME" as an environment variable. Use the login folder field instead.',
      },
    ]);
  });

  test.each<[RuntimeKind, string[], string | null]>([
    // Valid arguments including unknown trailing boolean flags
    ["opencode", ["--log-level", "debug", "--print-logs"], null],
    ["codex", ["-c", "model_reasoning_effort=high", "--strict-config", "--full-auto"], null],
    ["codex", ["-cmodel_reasoning_effort=high"], null],
    ["claude", ["--chrome", "--betas", "foo", "--debug", "--ide"], null],
    ["antigravity", [], null],
    // Blocked arguments and missing config values
    ["opencode", [""], "empty"],
    ["opencode", ["--port=1234"], "--port"],
    ["codex", ["-c"], "without a value"],
    ["codex", ["--config"], "without a value"],
    ["codex", ["--"], '"--"'],
    ["codex", ["--listen", "ws://127.0.0.1"], "--listen"],
    ["codex", ["daemon"], "daemon"],
    ["codex", ["-c", "mcp_servers.openducktor.enabled=false"], "mcp_servers.openducktor"],
    ["codex", ["-c", "mcp_servers={openducktor={enabled=false}}"], "mcp_servers"],
    ["codex", ["-c", '"mcp_servers"."openducktor".enabled=false'], "mcp_servers.openducktor"],
    ["codex", ["-c", 'mcp_servers."openducktor".enabled=false'], "mcp_servers.openducktor"],
    ["codex", ["-c", "mcp_servers . openducktor . enabled = false"], "mcp_servers.openducktor"],
    ["codex", ["--config=mcp_servers.openducktor.command=bad"], "mcp_servers.openducktor"],
    ["codex", ["-c=mcp_servers.openducktor.command=bad"], "mcp_servers.openducktor"],
    ["claude", ["--"], '"--"'],
    ["claude", ["-r123"], "-r"],
    ["claude", ["-w/tmp/wt"], "-w"],
    ["claude", ["-pc"], "-p"],
    ["claude", ["-hp"], "-p"],
    ["claude", ["--print"], "--print"],
    ["claude", ["--dangerously-skip-permissions"], "--dangerously-skip-permissions"],
    ["claude", ["--output-format=json"], "--output-format"],
    ["antigravity", ["--debug"], "does not accept launch arguments"],
  ])("validates %s arguments %j", (kind, args, expectedError) => {
    const error = validateRuntimeProfileArguments(kind, args, "Work");
    if (expectedError === null) expect(error).toBeNull();
    else expect(error).toContain(expectedError);
  });

  test("returns structured argument issues with exact row index including Codex -c two-token pairs", () => {
    expect(
      validateRuntimeProfileArgumentsIssues(
        "codex",
        ["--strict-config", "-c", "mcp_servers.openducktor.enabled=false", "--listen", "--config"],
        "Work",
      ),
    ).toEqual([
      {
        index: 2,
        argument: "mcp_servers.openducktor.enabled=false",
        inlineMessage:
          'Cannot override host-managed configuration "mcp_servers.openducktor.enabled" with "-c mcp_servers.openducktor.enabled=false".',
        summaryMessage:
          'Runtime profile "Work" cannot override host-managed configuration "mcp_servers.openducktor.enabled" with "-c mcp_servers.openducktor.enabled=false".',
      },
      {
        index: 3,
        argument: "--listen",
        inlineMessage: 'Cannot use blocked launch option "--listen".',
        summaryMessage: 'Runtime profile "Work" cannot use blocked launch option "--listen".',
      },
      {
        index: 4,
        argument: "--config",
        inlineMessage: 'Launch option "--config" requires a value.',
        summaryMessage: 'Runtime profile "Work" has launch option "--config" without a value.',
      },
    ]);

    expect(
      validateRuntimeProfileArgumentsIssues(
        "codex",
        ["--config=mcp_servers.openducktor.command=bad"],
        "Work",
      ),
    ).toEqual([
      {
        index: 0,
        argument: "--config=mcp_servers.openducktor.command=bad",
        inlineMessage:
          'Cannot override host-managed configuration "mcp_servers.openducktor.command" with "--config=mcp_servers.openducktor.command=bad".',
        summaryMessage:
          'Runtime profile "Work" cannot override host-managed configuration "mcp_servers.openducktor.command" with "--config=mcp_servers.openducktor.command=bad".',
      },
    ]);

    expect(validateRuntimeProfileArgumentsIssues("antigravity", ["--debug", "--verbose"])).toEqual([
      {
        index: 0,
        argument: "--debug",
        inlineMessage: "Does not accept launch arguments.",
        summaryMessage: "Runtime profile does not accept launch arguments.",
      },
      {
        index: 1,
        argument: "--verbose",
        inlineMessage: "Does not accept launch arguments.",
        summaryMessage: "Runtime profile does not accept launch arguments.",
      },
    ]);
  });
});
