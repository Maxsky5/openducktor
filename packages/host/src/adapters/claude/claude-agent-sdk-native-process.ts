import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { Options, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { errorMessage, HostOperationError } from "../../effect/host-errors";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";
import { withTimeout } from "./claude-agent-sdk-utils";
import { trackManagedProcess } from "../../infrastructure/process/managed-processes";

type ProcessState = {
  closing: boolean;
  confirmed: boolean;
  exited: Promise<void>;
  resolveExit: () => void;
  stderrTail: string;
  process?: SpawnedProcess;
};

const states = new WeakMap<ClaudeSessionContext, ProcessState>();

/**
 * Inserts profile arguments right before the SDK's `--output-format` flag so they follow any
 * node/bun interpreter and script path while preceding every host-owned SDK option.
 */
const insertClaudeProfileArguments = (
  sdkArgs: readonly string[],
  profileArguments: readonly string[] = [],
): string[] => {
  if (profileArguments.length === 0) return [...sdkArgs];
  const outputFormatIndex = sdkArgs.indexOf("--output-format");
  if (outputFormatIndex >= 0) {
    return [
      ...sdkArgs.slice(0, outputFormatIndex),
      ...profileArguments,
      ...sdkArgs.slice(outputFormatIndex),
    ];
  }
  return [...profileArguments, ...sdkArgs];
};

const spawnManagedClaudeProcess = (
  {
    command,
    args,
    cwd,
    env,
    signal,
  }: Parameters<NonNullable<Options["spawnClaudeCodeProcess"]>>[0],
  profileArguments: readonly string[],
  onStderr?: (text: string) => void,
) => {
  const child = spawn(command, insertClaudeProfileArguments(args, profileArguments), {
    cwd,
    env,
    signal,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  trackManagedProcess(child, { kind: "runtime" });
  if (onStderr) {
    const decoder = new StringDecoder("utf8");
    const emitStderr = (text: string): void => {
      if (text.length > 0) onStderr(text);
    };
    child.stderr.on("data", (chunk: Buffer) => emitStderr(decoder.write(chunk)));
    child.stderr.once("close", () => emitStderr(decoder.end()));
    child.stderr.on("error", (cause: Error) =>
      emitStderr(`Claude stderr read failed: ${cause.message}`),
    );
  }
  return child;
};

/**
 * Process spawner for one-shot Claude Agent SDK queries (catalogs, tool catalog, detached context,
 * text generation, executable probe, and model preview) with profile arguments and secret redaction.
 */
export const createClaudeProfileProcessSpawner = (options: {
  readonly profileArguments?: readonly string[] | undefined;
  readonly redact?: ((text: string) => string) | undefined;
  readonly stderr?: Options["stderr"] | undefined;
}): NonNullable<Options["spawnClaudeCodeProcess"]> => {
  const profileArguments = options.profileArguments ?? [];
  const redact = options.redact ?? ((text: string) => text);
  const onStderr =
    options.stderr || options.redact
      ? (text: string) => {
          options.stderr?.(redact(text));
        }
      : undefined;
  return (spawnOptions) => spawnManagedClaudeProcess(spawnOptions, profileArguments, onStderr);
};

/** Keep actual process exit separate from the SDK's bounded query cleanup. */
export const createClaudeNativeProcessSpawner = (
  session: ClaudeSessionContext,
  stderr?: Options["stderr"],
  options?: {
    readonly profileArguments?: readonly string[] | undefined;
    readonly redact?: ((text: string) => string) | undefined;
  },
): NonNullable<Options["spawnClaudeCodeProcess"]> => {
  const exit = Promise.withResolvers<void>();
  const profileArguments = options?.profileArguments ?? [];
  const redact = options?.redact ?? ((text: string) => text);
  const state: ProcessState = {
    closing: false,
    confirmed: false,
    exited: exit.promise,
    resolveExit: exit.resolve,
    stderrTail: "",
  };
  states.set(session, state);
  return (spawnOptions) => {
    if (state.closing) throw new Error("Claude session closed before its process started.");
    const child = spawnManagedClaudeProcess(spawnOptions, profileArguments, (text) => {
      const redacted = redact(text);
      state.stderrTail = redact(state.stderrTail + redacted).slice(-8_192);
      stderr?.(redacted);
    });
    state.process = child;
    const confirmExit = (): void => {
      state.confirmed = true;
      state.resolveExit();
    };
    child.once("exit", confirmExit);
    child.once("error", () => {
      // A failed spawn has no process to terminate. Other errors need an exit event.
      if (child.pid === undefined) confirmExit();
    });
    return child;
  };
};

export const withClaudeNativeProcessDiagnostic = (
  session: ClaudeSessionContext,
  cause: unknown,
): Error => {
  const redact = session.redact ?? ((text: string) => text);
  const redactedMessage = redact(errorMessage(cause));
  const stderr = states.get(session)?.stderrTail.trim();
  const redactedCause = redactError(cause, redact);
  if (stderr) {
    return new HostOperationError({
      operation: "claudeRuntime.nativeProcess",
      message: `${redactedMessage}\nstderr: ${redact(stderr)}`,
      cause: redactedCause,
    });
  }
  if (cause instanceof Error && redactedMessage === cause.message) {
    return redactedCause;
  }
  return new HostOperationError({
    operation: "claudeRuntime.nativeProcess",
    message: redactedMessage,
    cause: redactedCause,
  });
};

export const beginClaudeNativeProcessClose = (session: ClaudeSessionContext): void => {
  const state = states.get(session);
  if (!state) return;
  state.closing = true;
  if (!state.process) {
    state.confirmed = true;
    state.resolveExit();
  }
};

export const isClaudeNativeProcessClosed = (session: ClaudeSessionContext): boolean =>
  states.get(session)?.confirmed ?? true;

export const waitForClaudeNativeProcessExit = async (
  session: ClaudeSessionContext,
): Promise<void> => {
  const state = states.get(session);
  if (!state) return;
  await withTimeout(
    state.exited,
    10_000,
    `Claude Code did not confirm termination for session '${session.externalSessionId}'. Inspect the Claude process, then retry Stop or restart the runtime.`,
  );
};
