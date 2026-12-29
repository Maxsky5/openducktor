import { execFile, spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { z } from "zod";
import {
  errorMessage,
  HostOperationError,
  HostValidationError,
  type HostOperationErrorAggregate,
  type HostValidationErrorAggregate,
  toHostOperationError,
  toHostPathStatError,
} from "../../effect/host-errors";
import { createProcessCommandLaunch } from "../process/process-command-launch";
import { normalizeProcessEnvironment } from "../process/process-environment";

const execFileAsync = promisify(execFile);
/** A Git command that writes more than this to stdout or stderr fails. */
export const GIT_OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;
/** Node gives a failure without a Git exit status, such as a missing folder, a text code. */
const exitedGitCommandSchema = z.object({
  stdout: z.union([z.string(), z.instanceof(Buffer)]),
  stderr: z.union([z.string(), z.instanceof(Buffer).transform(String)]),
  code: z.number(),
});

const isOutputLimitError = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
const OUTPUT_LIMIT_MESSAGE = `Git wrote more than ${GIT_OUTPUT_LIMIT_BYTES / 1024 / 1024} MB of output, which is too large for OpenDucktor. Use a terminal to read it.`;
export type GitCommandResult = {
  stdout: string;
  stderr: string;
  exitCode?: number | null;
};
export type GitCommandError = HostOperationErrorAggregate | HostValidationErrorAggregate;
export type GitCommandRunner = (
  workingDirectory: string,
  args: string[],
  options?: {
    allowFailure?: boolean;
    stdin?: string;
    onStarted?: (() => void) | undefined;
    /** Consume stdout as it arrives. The result then contains no buffered stdout. */
    onStdout?: ((chunk: Buffer) => void) | undefined;
    /** Reject invalid UTF-8 before a write can change the bytes. */
    strictUtf8?: boolean;
    /** A status or numstat read has one record per path and grows with the file list. */
    records?: boolean;
    /** Variables that override the host environment for this command. */
    env?: Readonly<Record<string, string>> | undefined;
    /** Stops Git on abort. The command ends when Git ended, with the result of a failed command. */
    signal?: AbortSignal | undefined;
    /** Starts no command, and succeeds without output, when the environment has this variable. */
    unlessEnv?: string;
  },
) => Effect.Effect<
  GitCommandResult & {
    ok: boolean;
  },
  GitCommandError
>;
const createGitEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => ({
  ...normalizeProcessEnvironment(env, platform),
  GIT_TERMINAL_PROMPT: "0",
  // Read commands must not rewrite the index while the file tree reads its version.
  GIT_OPTIONAL_LOCKS: "0",
});
/** The validation field of a strict read whose output is not UTF-8 text. */
export const GIT_OUTPUT_ENCODING_FIELD = "gitOutputEncoding";
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });
/** A strict read gets stdout as bytes, so its decoding can reject bytes that are not UTF-8. */
const readStdout = (stdout: string | Buffer, strict: boolean, args: string[]) =>
  strict
    ? Effect.try({
        try: () => strictUtf8Decoder.decode(Buffer.from(stdout)),
        catch: () =>
          new HostValidationError({
            message: `git ${args[0] ?? ""} wrote output that is not UTF-8 text.`,
            field: GIT_OUTPUT_ENCODING_FIELD,
          }),
      })
    : Effect.succeed(String(stdout));
export type ResolveGitCommand = () => Effect.Effect<string, HostOperationErrorAggregate>;
export type GitCommandLaunchOptions = (
  | { command: string; resolveCommand?: never }
  | { command?: never; resolveCommand: ResolveGitCommand }
) & {
  platform?: NodeJS.Platform;
};

const createGitCommandResolver = (options: GitCommandLaunchOptions): ResolveGitCommand => {
  let cachedCommand: string | null = null;
  return () => {
    if (cachedCommand !== null) {
      return Effect.succeed(cachedCommand);
    }

    const nextCommand =
      options.resolveCommand === undefined
        ? Effect.succeed(options.command)
        : options.resolveCommand();
    return nextCommand.pipe(
      Effect.tap((resolvedCommand) =>
        Effect.sync(() => {
          cachedCommand = resolvedCommand;
        }),
      ),
    );
  };
};

const runSpawnedGit = (
  workingDirectory: string,
  args: string[],
  options: {
    allowFailure?: boolean;
    stdin: string;
    onStarted?: (() => void) | undefined;
    onStdout?: ((chunk: Buffer) => void) | undefined;
    signal?: AbortSignal | undefined;
  },
  env: NodeJS.ProcessEnv,
  command: string,
  platform: NodeJS.Platform,
): Effect.Effect<
  GitCommandResult & {
    ok: boolean;
  },
  HostOperationErrorAggregate
> =>
  Effect.callback<
    GitCommandResult & {
      ok: boolean;
    },
    HostOperationErrorAggregate
  >((resume, signal) => {
    let child: ReturnType<typeof spawn>;
    try {
      const launch = createProcessCommandLaunch(command, args, env, platform);
      child = spawn(launch.command, launch.args, {
        cwd: workingDirectory,
        env: launch.env,
        windowsHide: launch.windowsHide,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
      });
      if (child.pid !== undefined) options.onStarted?.();
    } catch (cause) {
      resume(Effect.fail(toHostOperationError(cause, "git.spawn", { args, workingDirectory })));
      return;
    }
    if (!child.stdin || !child.stdout || !child.stderr) {
      child.kill("SIGTERM");
      resume(
        Effect.fail(
          new HostOperationError({
            operation: "git.spawn",
            message: "Failed to start git with piped stdin, stdout, and stderr.",
            details: { args, workingDirectory },
          }),
        ),
      );
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (
      effect: Effect.Effect<
        GitCommandResult & {
          ok: boolean;
        },
        HostOperationErrorAggregate
      >,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", abort);
      options.signal?.removeEventListener("abort", stop);
      child.off("error", onError);
      child.off("close", onClose);
      resume(effect);
    };
    const stop = () => void child.kill("SIGTERM");
    const abort = (): void => {
      stop();
      finish(
        Effect.fail(
          new HostOperationError({
            operation: "git.spawn",
            message: "Git command was aborted.",
            details: { args, workingDirectory },
          }),
        ),
      );
    };
    const onError = (cause: Error) =>
      finish(Effect.fail(toHostOperationError(cause, "git.spawn", { args, workingDirectory })));
    const onClose = (code: number | null) => {
      if (code === 0) {
        finish(Effect.succeed({ ok: true, stdout, stderr, exitCode: code }));
        return;
      }
      if (options.allowFailure) {
        finish(Effect.succeed({ ok: false, stdout, stderr, exitCode: code }));
        return;
      }
      finish(
        Effect.fail(
          new HostOperationError({
            operation: "git.spawn",
            message: combineOutput(stdout, stderr),
            details: { args },
          }),
        ),
      );
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) stop();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }

    child.stderr.setEncoding("utf8");
    if (options.onStdout) {
      child.stdout.on("data", options.onStdout);
    } else {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
    }
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", onError);
    child.on("close", onClose);
    // Git can end before it reads all of its input. The close event reports its exit status.
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin);
  });
export const createDefaultGitRunner = (
  readEnv: () => NodeJS.ProcessEnv,
  launchOptions: GitCommandLaunchOptions,
): GitCommandRunner => {
  const resolveCommand = createGitCommandResolver(launchOptions);
  return (workingDirectory, args, options) =>
    Effect.gen(function* () {
      const platform = launchOptions.platform ?? process.platform;
      const commandEnv = { ...createGitEnvironment(readEnv(), platform), ...options?.env };
      if (options?.unlessEnv !== undefined && commandEnv[options.unlessEnv] !== undefined) {
        return { ok: true, stdout: "", stderr: "", exitCode: 0 };
      }
      const command = yield* resolveCommand();
      const spawned =
        options?.onStdout !== undefined ||
        options?.stdin !== undefined ||
        options?.onStarted !== undefined ||
        options?.signal !== undefined;
      if (options?.records) {
        const chunks: Buffer[] = [];
        const result = yield* runSpawnedGit(
          workingDirectory,
          args,
          {
            allowFailure: options.allowFailure === true,
            stdin: "",
            onStdout: (chunk) => {
              chunks.push(chunk);
            },
          },
          commandEnv,
          command,
          platform,
        );
        const stdout = yield* readStdout(Buffer.concat(chunks), options.strictUtf8 === true, args);
        return { ...result, stdout };
      }
      if (spawned && options.strictUtf8) {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "git.spawn",
            message:
              "A Git read with stdin or a start callback cannot check that its output is UTF-8 text.",
            details: { args },
          }),
        );
      }
      if (spawned) {
        return yield* runSpawnedGit(
          workingDirectory,
          args,
          {
            allowFailure: options.allowFailure === true,
            stdin: options.stdin ?? "",
            onStarted: options.onStarted,
            onStdout: options.onStdout,
            signal: options.signal,
          },
          commandEnv,
          command,
          platform,
        );
      }
      const launch = createProcessCommandLaunch(command, args, commandEnv, platform);
      const exit = yield* Effect.result(
        Effect.tryPromise({
          try: (signal) =>
            execFileAsync(launch.command, launch.args, {
              cwd: workingDirectory,
              env: launch.env,
              maxBuffer: GIT_OUTPUT_LIMIT_BYTES,
              encoding: options?.strictUtf8 ? "buffer" : "utf8",
              signal,
              windowsHide: launch.windowsHide,
              windowsVerbatimArguments: launch.windowsVerbatimArguments,
            }),
          catch: (cause) =>
            isOutputLimitError(cause) ? new Error(OUTPUT_LIMIT_MESSAGE, { cause }) : cause,
        }),
      );
      if (exit._tag === "Success") {
        const stdout = yield* readStdout(exit.success.stdout, options?.strictUtf8 === true, args);
        return { ok: true, stdout, stderr: String(exit.success.stderr), exitCode: 0 };
      }
      if (options?.allowFailure) {
        const failed = exit.failure;
        const exited = exitedGitCommandSchema.safeParse(failed);
        if (!exited.success) {
          return { ok: false, stdout: "", stderr: errorMessage(failed), exitCode: null };
        }
        const { stdout, stderr, code } = exited.data;
        return {
          ok: false,
          stdout: yield* readStdout(stdout, options.strictUtf8 === true, args),
          stderr,
          exitCode: code,
        };
      }
      return yield* Effect.fail(
        toHostOperationError(exit.failure, "git.execFile", { args, workingDirectory }),
      );
    });
};

export const requireNonEmptyEffect = (
  value: string,
  label: string,
): Effect.Effect<string, HostValidationError> => {
  const trimmed = value.trim();
  return trimmed
    ? Effect.succeed(trimmed)
    : Effect.fail(
        new HostValidationError({
          message: `git ${label} cannot be empty`,
          field: label,
        }),
      );
};
export const combineOutput = (stdout: string, stderr: string): string => {
  const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
  return output.length > 0 ? output : "no output";
};
export const combineOptionalOutput = (stdout: string, stderr: string): string =>
  [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
export const runGit = (runner: GitCommandRunner, workingDirectory: string, args: string[]) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, args);
    return result.stdout;
  });
/** Reads output that a write applies again, so a byte that is not UTF-8 fails the read. */
export const runGitStrictUtf8 = (
  runner: GitCommandRunner,
  workingDirectory: string,
  args: string[],
) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, args, { strictUtf8: true });
    return result.stdout;
  });
export const runGitAllowFailure = (
  runner: GitCommandRunner,
  workingDirectory: string,
  args: string[],
): Effect.Effect<
  GitCommandResult & {
    ok: boolean;
  },
  GitCommandError
> => runner(workingDirectory, args, { allowFailure: true });
export const runGitWithStdin = (
  runner: GitCommandRunner,
  workingDirectory: string,
  args: string[],
  stdin: string,
) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, args, { stdin });
    return result.stdout;
  });
export const runGitWithStdinAllowFailure = (
  runner: GitCommandRunner,
  workingDirectory: string,
  args: string[],
  stdin: string,
): Effect.Effect<
  GitCommandResult & {
    ok: boolean;
  },
  GitCommandError
> => runner(workingDirectory, args, { allowFailure: true, stdin });
export const referenceExists = (
  runner: GitCommandRunner,
  workingDirectory: string,
  reference: string,
) =>
  Effect.gen(function* () {
    const targetRef = yield* requireNonEmptyEffect(reference, "reference");
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "rev-parse",
      "--verify",
      "--quiet",
      targetRef,
    ]);
    return result.ok;
  });
export const resolveGitCommonDirectory = (runner: GitCommandRunner, workingDirectory: string) =>
  Effect.gen(function* () {
    const output = yield* runGit(runner, workingDirectory, ["rev-parse", "--git-common-dir"]);
    const commonDir = output.trim();
    if (!commonDir) {
      return yield* Effect.fail(
        new HostValidationError({
          message: `Git common directory is empty for ${workingDirectory}`,
          field: "gitCommonDir",
          details: { workingDirectory },
        }),
      );
    }
    const absoluteCommonDir = path.isAbsolute(commonDir)
      ? commonDir
      : path.join(workingDirectory, commonDir);
    return yield* Effect.tryPromise({
      try: () => realpath(absoluteCommonDir),
      catch: (cause) => toHostOperationError(cause, "git.resolveGitCommonDirectory.realpath"),
    });
  });
/** One process reads the work tree state, checkout root, and shared Git directory. */
export const readGitCheckout = (runner: GitCommandRunner, directory: string) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, directory, [
      "rev-parse",
      "--is-inside-work-tree",
      "--show-toplevel",
      "--git-common-dir",
    ]);
    // Git fails outside a repository and inside a Git directory, which has no work tree.
    if (!result.ok) return null;
    const [insideWorkTree, root, commonDirectory] = result.stdout.split(/\r?\n/u);
    if (insideWorkTree !== "true") return null;
    if (!root || !commonDirectory) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.readCheckout",
          message: `Git returned an incomplete checkout for ${directory}.`,
          details: { directory, output: result.stdout },
        }),
      );
    }
    return yield* Effect.tryPromise({
      try: async () => ({
        root: await realpath(root),
        // Git prints the shared Git directory relative to the directory that it reads.
        commonDirectory: await realpath(path.resolve(directory, commonDirectory)),
      }),
      catch: (cause) => toHostOperationError(cause, "git.readCheckout.realpath", { directory }),
    });
  });
/** The real path of a path, or null when the path is missing. */
export const realPathIfPresent = (inputPath: string) =>
  Effect.tryPromise({
    try: () => realpath(inputPath),
    catch: (cause) => toHostPathStatError(cause, "git.realPath", inputPath),
  }).pipe(Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(null)));
export const pathExists = (inputPath: string) =>
  Effect.tryPromise({
    try: () => stat(inputPath),
    catch: (cause) => toHostPathStatError(cause, "git.pathExists", inputPath),
  }).pipe(
    Effect.as(true),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );
