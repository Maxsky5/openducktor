import { mkdir, realpath, rm, rmdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";
import { type GitCommandRunner, runGit } from "./git-command-runner";
import { readNoPromptEnvironment } from "./git-remote-fetch";

/** Removes the folder that a failed clone created. `rmdir` keeps a folder that has any content. */
const removeEmptyFolder = (path: string) =>
  Effect.tryPromise(() => rmdir(path)).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

const remoteHost = (url: string) =>
  /^git@([^:]+):/u.exec(url)?.[1] ?? (URL.canParse(url) ? new URL(url).hostname : "the server");

/** The command that opens an SSH connection to the server of a clone address. */
const sshCheckCommand = (url: string) => {
  // Git can rewrite an HTTPS address to SSH, and then its port is not the SSH port.
  const port = /^ssh:/iu.test(url) ? new URL(url).port : "";
  return `ssh ${port ? `-p ${port} ` : ""}-T git@${remoteHost(url)}`;
};

/**
 * Why Git could not clone, from its English messages. The first match wins, because SSH ends each
 * failure with the same line about access rights. The text never repeats the Git output, which can
 * have credentials of a rewritten address.
 */
const cloneFailureReasons: readonly [
  pattern: RegExp,
  reason: (host: string, url: string) => string,
][] = [
  [
    /host key verification failed|remote host identification has changed|host key is known/iu,
    (host, url) =>
      `The runner does not trust the SSH host key of ${host}. Run ${sshCheckCommand(url)} on the runner to check and save the key.`,
  ],
  [
    /could not resolve host|failed to connect|couldn't connect|connection (?:refused|reset|closed|timed out)|operation timed out|network is unreachable|no route to host/iu,
    (host) => `The runner cannot reach ${host}. Check the address and the network of the runner.`,
  ],
  [
    /certificate/iu,
    (host) =>
      `The runner does not trust the TLS certificate of ${host}. Install its certificate authority on the runner.`,
  ],
  [
    /permission denied \(|authentication failed|could not read (?:username|password)|invalid username|returned error: 40[13]/iu,
    (host) =>
      `${host} did not accept the Git credentials of the runner. Check its SSH key or credential helper, and load an SSH key with a passphrase into the SSH agent. A missing repository can give the same answer.`,
  ],
  [
    /not found|could not be found|returned error: 404|does not appear to be a git repository|does not exist/iu,
    (host) =>
      `${host} has no such repository, or the account of the runner cannot see it. Check the address and the access.`,
  ],
  [
    /returned error: 30\d|redirect/iu,
    (host) => `${host} moved this repository. Use its current address.`,
  ],
  [/no space left/iu, () => "The disk of the runner is full. Free some space."],
  [
    /cannot run ssh|ssh: (?:command )?not found/iu,
    () => "The runner has no SSH client. Install one, or use the HTTPS address.",
  ],
];

const cloneFailureReason = (url: string, stderr: string) =>
  cloneFailureReasons.find(([pattern]) => pattern.test(stderr))?.[1](remoteHost(url), url) ??
  "Git gave an unknown error. Run git clone with this address in a terminal on the runner to see it.";

type RunningClone = { readonly stop: AbortController; readonly ended: Promise<void> };

/** Clones with the Git credentials of the machine, and stops a running clone. */
export const createGitCloneMethods = (
  runner: GitCommandRunner,
  readEnv: () => NodeJS.ProcessEnv,
): Pick<MachineGitPort, "clone" | "cancelClone"> => {
  // The exclusive folder create gives each running clone its own destination.
  const running = new Map<string, RunningClone>();

  /**
   * Git can select the SSH command, and so the key, by the repository folder or its remote address
   * (`includeIf`). So an empty repository stands in for the clone while Git reads the command.
   */
  const readCloneEnvironment = (url: string, repoPath: string) =>
    runGit(runner, repoPath, ["init", "--quiet"]).pipe(
      Effect.andThen(
        readNoPromptEnvironment(
          (directory, args, options) =>
            runner(directory, ["-c", `remote.origin.url=${url}`, ...args], options),
          readEnv(),
          repoPath,
        ),
      ),
      Effect.onExit(() =>
        Effect.tryPromise({
          try: () => rm(join(repoPath, ".git"), { recursive: true, force: true, maxRetries: 3 }),
          catch: (cause) =>
            new HostOperationError({
              operation: "checkouts.clone",
              message: `Could not prepare the clone. Remove ${repoPath} on the runner before you use this destination again.`,
              cause,
            }),
        }),
      ),
    );

  const cloneInto = (url: string, repoPath: string, signal: AbortSignal) =>
    Effect.gen(function* () {
      const result = yield* readCloneEnvironment(url, repoPath).pipe(
        Effect.flatMap((noPrompt) =>
          runner(repoPath, ["-c", "http.followRedirects=false", "clone", "--", url, "."], {
            allowFailure: true,
            // The failure reasons match the messages of the C locale.
            env: { ...noPrompt, LC_ALL: "C" },
            signal,
          }),
        ),
        Effect.tapError(() => removeEmptyFolder(repoPath)),
      );
      if (signal.aborted) {
        // The clone created this folder, so all its content comes from the clone.
        yield* Effect.tryPromise({
          try: () => rm(repoPath, { recursive: true, force: true, maxRetries: 3 }),
          catch: (cause) =>
            new HostOperationError({
              operation: "checkouts.cancelClone",
              message: `The clone was cancelled. Remove ${repoPath} on the runner before you use this destination again.`,
              cause,
            }),
        });
        return yield* new HostValidationError({
          field: "destination",
          message: "The clone was cancelled. The runner removed its files.",
        });
      }
      if (!result.ok) {
        // Git empties the folder after a failure, so the same destination stays usable.
        const removed = yield* removeEmptyFolder(repoPath);
        return yield* new HostOperationError({
          operation: "checkouts.clone",
          message: `Git clone failed. ${cloneFailureReason(url, result.stderr)} ${removed ? "Then try again." : `Inspect ${repoPath} before trying again.`}`,
        });
      }
      return repoPath;
    });

  return {
    clone: (url, destination) =>
      Effect.gen(function* () {
        if (!isAbsolute(destination))
          return yield* new HostValidationError({
            field: "destination",
            message: "Choose an absolute destination on the runner.",
          });
        // The exclusive create refuses every existing entry and keeps the checkout private to its user.
        const repoPath = yield* Effect.tryPromise({
          try: async () => {
            await mkdir(destination, { mode: 0o700 });
            return realpath(destination);
          },
          catch: (cause) =>
            new HostValidationError({
              field: "destination",
              message:
                "Cannot create the clone destination. Choose a new folder in a writable directory on the runner.",
              cause,
            }),
        });
        const stop = new AbortController();
        const { promise: ended, resolve } = Promise.withResolvers<void>();
        running.set(destination, { stop, ended });
        return yield* cloneInto(url, repoPath, stop.signal).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running.delete(destination);
              resolve();
            }),
          ),
        );
      }),
    cancelClone: (destination) =>
      Effect.gen(function* () {
        const clone = running.get(destination);
        if (!clone) return false;
        clone.stop.abort();
        yield* Effect.promise(() => clone.ended);
        return true;
      }),
  };
};
