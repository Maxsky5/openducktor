import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";
import { MissingRemoteRefError } from "../../ports/missing-remote-ref-error";
import {
  combineOptionalOutput,
  combineOutput,
  type GitCommandError,
  type GitCommandRunner,
  runGitAllowFailure,
} from "./git-command-runner";
import { nonEmptyLines } from "./git-status";

/** The fetch methods of the Git port. */
export const createGitRemoteFetchMethods = (
  runner: GitCommandRunner,
  readEnv: () => NodeJS.ProcessEnv,
): Pick<MachineGitPort, "fetchRemote" | "fetchRemoteTargetRef" | "readRemoteFetchRefspecs"> => ({
  fetchRemote: (repoPath, remote) => fetchRemote(runner, readEnv(), repoPath, remote),
  fetchRemoteTargetRef: (repoPath, remote, sourceRef, trackingRef) =>
    fetchRemoteTargetRef(runner, readEnv(), repoPath, remote, sourceRef, trackingRef),
  readRemoteFetchRefspecs: (repoPath, remote) => readRemoteFetchRefspecs(runner, repoPath, remote),
});

/** `readMissingRemoteRef` reads the English text of Git in every locale of the user. */
const ENGLISH_OUTPUT = { LC_ALL: "C" } as const;

/** The ref that a failed fetch did not find on the remote, or null for another failure. */
const readMissingRemoteRef = (output: string): string | null =>
  /couldn't find remote ref (\S+)/i.exec(output)?.[1] ?? null;

/**
 * Fetches the configured refspecs of one remote and prunes the branches that the remote deleted.
 * Git and SSH never ask for input, so a fetch that needs credentials or a host key confirmation
 * fails. The fetch keeps FETCH_HEAD, which belongs to the user of the checkout. Returns the Git
 * output.
 */
export const fetchRemote = (
  runner: GitCommandRunner,
  env: NodeJS.ProcessEnv,
  repoPath: string,
  remote: string,
): Effect.Effect<string, GitCommandError> =>
  Effect.gen(function* () {
    const result = yield* runner(
      repoPath,
      ["fetch", "--prune", "--no-write-fetch-head", "--end-of-options", remote],
      {
        allowFailure: true,
        env: { ...(yield* readNoPromptEnvironment(runner, env, repoPath)), ...ENGLISH_OUTPUT },
      },
    );
    if (!result.ok) {
      const output = combineOutput(result.stdout, result.stderr);
      const failure = {
        operation: "git.fetch",
        message: `git fetch ${remote} failed: ${output}`,
      };
      // A refspec without a wildcard fails the whole fetch when its ref is gone.
      const missingRef = readMissingRemoteRef(output);
      if (missingRef !== null)
        return yield* new MissingRemoteRefError({
          ...failure,
          details: { repoPath, remote, missingRef },
        });
      return yield* new HostOperationError({ ...failure, details: { repoPath, remote } });
    }
    return combineOptionalOutput(result.stdout, result.stderr) || `Fetched ${remote}`;
  });

/** Reads the configured `remote.<remote>.fetch` refspecs of a repository. */
export const readRemoteFetchRefspecs = (
  runner: GitCommandRunner,
  repoPath: string,
  remote: string,
): Effect.Effect<string[], GitCommandError> =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, repoPath, [
      "config",
      "--get-all",
      `remote.${remote}.fetch`,
    ]);
    if (!result.ok) {
      // `git config --get-all` exits with 1 when the key is unset.
      if (result.exitCode === 1) {
        return [];
      }
      return yield* new HostOperationError({
        operation: "git.config.read_fetch_refspecs",
        message: `Could not read fetch refspecs for remote ${remote}: ${combineOutput(result.stdout, result.stderr)}`,
        details: { repoPath, remote },
      });
    }
    return nonEmptyLines(result.stdout);
  });

/**
 * Fetches one specific remote ref (`sourceRef`) into `trackingRef` and changes no other branch. The
 * empty `--refmap` makes Git ignore the configured refspecs, which can map the same remote ref to a
 * local branch. Returns `missing` when the remote no longer has `sourceRef`.
 */
export const fetchRemoteTargetRef = (
  runner: GitCommandRunner,
  env: NodeJS.ProcessEnv,
  repoPath: string,
  remote: string,
  sourceRef: string,
  trackingRef: string,
): Effect.Effect<
  { outcome: "fetched"; output: string } | { outcome: "missing" },
  GitCommandError
> =>
  Effect.gen(function* () {
    const noPromptEnv = yield* readNoPromptEnvironment(runner, env, repoPath);
    const result = yield* runner(
      repoPath,
      [
        "fetch",
        "--no-write-fetch-head",
        "--refmap=",
        "--end-of-options",
        remote,
        `+${sourceRef}:${trackingRef}`,
      ],
      { allowFailure: true, env: { ...noPromptEnv, ...ENGLISH_OUTPUT } },
    );
    if (!result.ok) {
      const output = combineOutput(result.stdout, result.stderr);
      if (readMissingRemoteRef(output) !== null) {
        return { outcome: "missing" as const };
      }
      return yield* new HostOperationError({
        operation: "git.fetch",
        message: `git fetch ${remote} failed: ${output}`,
        details: { repoPath, remote, sourceRef, trackingRef },
      });
    }
    return {
      outcome: "fetched" as const,
      output:
        combineOptionalOutput(result.stdout, result.stderr) || `Fetched ${remote} ${sourceRef}`,
    };
  });

/** The variables that stop every question of Git, its credential helpers, and SSH. */
export const readNoPromptEnvironment = (
  runner: GitCommandRunner,
  env: NodeJS.ProcessEnv,
  directory: string,
): Effect.Effect<Record<string, string>, GitCommandError> =>
  readNoPromptSshCommand(runner, env, directory).pipe(
    Effect.map((sshCommand) => ({
      // An empty value makes Git skip every askpass program, also one that a terminal sets.
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      GIT_SSH_COMMAND: sshCommand,
    })),
  );

/**
 * The SSH command that Git would use, with the option that stops its prompts. Git picks the
 * command and the program variant as `connect.c` does: `GIT_SSH_COMMAND`, `core.sshCommand`, then
 * `GIT_SSH`, and `GIT_SSH_VARIANT`, `ssh.variant`, then the program name.
 */
const readNoPromptSshCommand = (
  runner: GitCommandRunner,
  env: NodeJS.ProcessEnv,
  repoPath: string,
): Effect.Effect<string, GitCommandError> =>
  Effect.gen(function* () {
    const envCommand = env.GIT_SSH_COMMAND?.trim();
    const envVariant = env.GIT_SSH_VARIANT?.trim();
    const config =
      envCommand && envVariant ? new Map<string, string>() : yield* readSshConfig(runner, repoPath);
    const command = envCommand || config.get("core.sshcommand");
    const gitSsh = env.GIT_SSH?.trim();
    const variantName = envVariant || config.get("ssh.variant");
    const variant = variantName
      ? (NAMED_SSH_VARIANTS.get(variantName) ?? "ssh")
      : programSshVariant(command ? firstShellWord(command) : (gitSsh ?? "ssh"));
    const batchOption = SSH_BATCH_OPTIONS[variant];
    const sshCommand = command ?? (gitSsh ? quoteShellWord(gitSsh) : "ssh");
    return batchOption ? `${sshCommand} ${batchOption}` : sshCommand;
  });

type SshVariant = "auto" | "simple" | "ssh" | "plink" | "putty" | "tortoiseplink";

/** The option that stops the prompts of each variant. */
const SSH_BATCH_OPTIONS = {
  ssh: "-o BatchMode=yes",
  // Git cannot tell this program from ssh before it runs, and most wrappers run ssh.
  auto: "-o BatchMode=yes",
  plink: "-batch",
  putty: "-batch",
  // Git adds `-batch` itself.
  tortoiseplink: null,
  // This program takes no options.
  simple: null,
} satisfies Record<SshVariant, string | null>;

/** Reads `core.sshCommand` and `ssh.variant` in one Git call, by their lowercase keys. */
const readSshConfig = (
  runner: GitCommandRunner,
  repoPath: string,
): Effect.Effect<Map<string, string>, GitCommandError> =>
  runGitAllowFailure(runner, repoPath, [
    "config",
    "--get-regexp",
    "^(core\\.sshcommand|ssh\\.variant)$",
  ]).pipe(
    Effect.map((result) => {
      const values = new Map<string, string>();
      if (!result.ok) return values;
      for (const line of result.stdout.split("\n")) {
        const separator = line.indexOf(" ");
        const value = separator < 0 ? "" : line.slice(separator + 1).trim();
        if (value) values.set(line.slice(0, separator).toLowerCase(), value);
      }
      return values;
    }),
  );

/** The variant names that Git knows. Git maps any other name to `ssh`. */
const NAMED_SSH_VARIANTS = new Map<string, SshVariant>([
  ["auto", "auto"],
  ["simple", "simple"],
  ["plink", "plink"],
  ["putty", "putty"],
  ["tortoiseplink", "tortoiseplink"],
]);

const programSshVariant = (program: string): SshVariant => {
  const name = program
    .split(/[\\/]/)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/, "");
  if (name === "ssh" || name === "plink" || name === "tortoiseplink") return name;
  return "auto";
};

/** The first word of a shell command, without its quotes. */
const firstShellWord = (command: string): string => {
  const quote = command[0];
  if (quote === "'" || quote === '"') {
    const end = command.indexOf(quote, 1);
    return end < 0 ? command.slice(1) : command.slice(1, end);
  }
  return command.split(/\s/, 1)[0] ?? command;
};

const quoteShellWord = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;
