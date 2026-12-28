import { HostValidationError } from "../../effect/host-errors";

const WINDOWS_SHELL_NEWLINE_PATTERN = /[\r\n]/u;

export const assertNoWindowsShellNewlines = (
  value: string,
  field: "argument" | "command",
): void => {
  if (WINDOWS_SHELL_NEWLINE_PATTERN.test(value)) {
    throw new HostValidationError({
      field,
      message: `Windows shell ${field} cannot contain carriage returns or newlines.`,
    });
  }
};

export const assertSafeWindowsBatchValue = (value: string, field: "argument" | "command"): void => {
  assertNoWindowsShellNewlines(value, field);
  if (value.includes('"')) {
    throw new HostValidationError({
      field,
      message: `Windows batch ${field} cannot contain double quotes.`,
    });
  }
};

const windowsBatchEnvReference = (name: string): string => `"%${name}%"`;

/**
 * Escapes a value that `cmd.exe` expands inside an existing "%VAR%" pair. The program reads a
 * backslash before the closing quote as an escape, so each trailing backslash is doubled.
 */
export const escapeWindowsQuotedArgumentValue = (value: string): string =>
  value.replace(/\\+$/u, "$&$&");

export const buildWindowsBatchEnvCommandLine = (
  commandEnvName: string,
  argEnvNames: readonly string[],
): string => {
  const invocation = [
    windowsBatchEnvReference(commandEnvName),
    ...argEnvNames.map(windowsBatchEnvReference),
  ].join(" ");
  return `"${invocation}"`;
};
