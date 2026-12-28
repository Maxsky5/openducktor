import type { Effect } from "effect";
import type {
  HostOperationErrorAggregate,
  HostPathAccessErrorAggregate,
} from "../effect/host-errors";

export type SystemCommandRunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv | undefined;
  timeoutMs?: number;
  stdoutEncoding?: "utf8" | "base64";
  maxStdoutBytes?: number;
  /**
   * The command can be an app that runs until the user closes it, such as a terminal. An app that
   * still runs after the start time (`timeoutMs`) is a success and keeps running. On macOS and
   * Linux, it also keeps running after the host stops. The result has no output, because an app
   * dies when its output pipe closes.
   */
  staysOpen?: boolean;
};

export type SystemCommandRunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
};

export type SystemCommandResolveOptions = {
  env?: NodeJS.ProcessEnv;
  searchPath?: readonly string[];
};

export type SystemCommandPort = {
  resolveCommandPath(
    command: string,
    options?: SystemCommandResolveOptions,
  ): Effect.Effect<string | null, HostPathAccessErrorAggregate>;
  /**
   * Reads the first non-empty line of a version command. It disables the standard terminal color
   * environment variables, so CLIs that honor them return plain text.
   */
  versionCommand(
    command: string,
    args: string[],
    options?: SystemCommandRunOptions,
  ): Effect.Effect<string | null, HostPathAccessErrorAggregate>;
  runCommandAllowFailure(
    command: string,
    args: string[],
    options?: SystemCommandRunOptions,
  ): Effect.Effect<SystemCommandRunResult, HostOperationErrorAggregate>;
};
