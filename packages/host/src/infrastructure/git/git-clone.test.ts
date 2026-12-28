import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { gitFixtureEnv, initGitRepository } from "../../test-support/git-repository-fixture";
import { createGitCloneMethods } from "./git-clone";
import { createDefaultGitRunner, type GitCommandRunner } from "./git-command-runner";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "odt-git-clone-")));
});
afterEach(() => rm(base, { recursive: true, force: true }));

/** The Git of this machine, with only the configuration in `base` and the variables of `env`. */
const machineGit = (env: NodeJS.ProcessEnv = {}) => {
  const readEnv = () => ({
    ...gitFixtureEnv,
    GIT_SSH: undefined,
    GIT_SSH_COMMAND: undefined,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(base, ".gitconfig"),
    HOME: base,
    ...env,
  });
  return createGitCloneMethods(createDefaultGitRunner(readEnv, { command: "git" }), readEnv);
};
/** A Git that fails with `stderr` after `work` ran in the clone folder. */
const failingGit = (stderr: string, work?: (directory: string) => Promise<void>) => {
  const runner: GitCommandRunner = (directory, args) =>
    Effect.promise(async () => {
      if (args[0] === "init") return { ok: true, stdout: "", stderr: "" };
      if (args.includes("config")) return { ok: false, stdout: "", stderr: "" };
      await work?.(directory);
      return { ok: false, stdout: "", stderr };
    });
  return createGitCloneMethods(runner, () => ({}));
};

describe("Git clone", () => {
  test("clones to the same destination after a failed clone", async () => {
    const git = machineGit();
    const source = join(base, "source");
    const destination = join(base, "checkout");
    const clone = () => run(git.clone(pathToFileURL(source).href, destination));
    const failure = await clone().catch(String);
    expect(failure).toContain("Git clone failed.");
    expect(failure).toContain("no such repository");
    expect(failure).not.toContain("source");
    expect(await readdir(base)).toEqual([]);

    await mkdir(source);
    initGitRepository(source, "main");
    expect(await clone()).toBe(destination);
    expect((await readdir(destination)).includes(".git")).toBe(true);
    // Other users of the machine cannot read the checkout. Windows has no POSIX mode.
    if (process.platform !== "win32") expect((await stat(destination)).mode & 0o777).toBe(0o700);
  });

  test("a broken Git configuration names its cause and keeps the destination free", async () => {
    await writeFile(join(base, ".gitconfig"), "[core\n");
    await expect(
      run(machineGit().clone("https://git.example/org/demo.git", join(base, "checkout"))),
    ).rejects.toThrow("bad config line 1");
    expect(await readdir(base)).toEqual([".gitconfig"]);
  });

  test("keeps the content that a failed clone leaves and names its folder", async () => {
    const destination = join(base, "checkout");
    const git = failingGit("Permission denied (publickey).", (directory) =>
      writeFile(join(directory, "left"), "kept"),
    );
    await expect(run(git.clone("git@git.example:org/demo.git", destination))).rejects.toThrow(
      `Inspect ${destination} before trying again.`,
    );
    expect(await readFile(join(destination, "left"), "utf8")).toBe("kept");
  });

  test("keeps an existing clone destination and starts no clone", async () => {
    const git = createGitCloneMethods(
      () => Effect.die("unexpected Git command"),
      () => ({}),
    );
    await mkdir(join(base, "empty"));
    await writeFile(join(base, "file"), "kept");
    await symlink(join(base, "missing"), join(base, "link"), "junction");
    for (const name of ["empty", "file", "link", "absent/child"])
      await expect(
        run(git.clone("https://git.example/org/demo.git", join(base, name))),
      ).rejects.toThrow("Choose a new folder in a writable directory");
    expect((await readdir(base)).sort()).toEqual(["empty", "file", "link"]);
    expect(await readFile(join(base, "file"), "utf8")).toBe("kept");
  });

  test.each([
    [
      "Host key verification failed.\nfatal: Could not read from remote repository.",
      "Run ssh -T git@git.example on the runner",
    ],
    [
      "git@git.example: Permission denied (publickey).\nfatal: Could not read from remote repository.",
      "did not accept the Git credentials",
    ],
    [
      "fatal: could not read Username for 'https://token@git.example': terminal prompts disabled",
      "did not accept the Git credentials",
    ],
    ["ERROR: Repository not found.", "git.example has no such repository"],
    [
      "fatal: unable to access 'https://git.example/': Could not resolve host: git.example",
      "cannot reach git.example",
    ],
    [
      "fatal: unable to access 'https://git.example/': The requested URL returned error: 301",
      "git.example moved this repository",
    ],
    [
      "fatal: unable to access 'https://git.example/': SSL certificate problem: unable to get local issuer certificate",
      "TLS certificate of git.example",
    ],
    ["fatal: early EOF https://token@git.example", "Git gave an unknown error"],
  ])("explains %p without its text", async (stderr, reason) => {
    const failure = await run(
      failingGit(stderr).clone("git@git.example:org/demo.git", join(base, "checkout")),
    ).catch(String);
    expect(failure).toContain(reason);
    expect(failure).not.toContain("token");
    expect(await readdir(base)).toEqual([]);
  });

  test.each([
    ["ssh://git@git.example:2222/group/demo.git", "Run ssh -p 2222 -T git@git.example on"],
    ["ssh://git@git.example/group/demo.git", "Run ssh -T git@git.example on"],
    // Git can rewrite HTTPS to SSH. The port of the address is then the HTTPS port.
    ["https://git.example:8443/group/demo.git", "Run ssh -T git@git.example on"],
  ])("names the SSH command that saves the host key of %s", async (url, command) => {
    const git = failingGit("Host key verification failed.");
    await expect(run(git.clone(url, join(base, "checkout")))).rejects.toThrow(command);
  });
});

// A shell script stands in for SSH.
describe.skipIf(process.platform === "win32")("Git clone over SSH", () => {
  const fakeSsh = async (script: string) => {
    const ssh = join(base, "ssh");
    await writeFile(ssh, `#!/bin/sh\n${script}\n`);
    await chmod(ssh, 0o755);
    return ssh;
  };

  test("never asks for a host key or a passphrase", async () => {
    const log = join(base, "args");
    const ssh = await fakeSsh(`echo "$*" > '${log}'; exit 255`);
    const git = machineGit({ GIT_SSH_COMMAND: `'${ssh}'`, SSH_ASKPASS: "/bin/false" });
    await expect(run(git.clone("git@git.example:org/demo.git", join(base, "c")))).rejects.toThrow(
      "Git clone failed.",
    );
    expect(await readFile(log, "utf8")).toContain("-o BatchMode=yes");
  });

  test.each([
    ["the folder", () => `gitdir:${base}/work/`],
    ["the remote address", () => "hasconfig:remote.*.url:git@git.example:org/**"],
  ])("uses the SSH command that Git selects by %s, without prompts", async (_name, condition) => {
    const log = join(base, "args");
    await mkdir(join(base, "org/demo.git"), { recursive: true });
    initGitRepository(join(base, "org/demo.git"), "main");
    // The connection stays open until Git has the repository, as with a real server.
    const ssh = await fakeSsh(
      `[ "$1" = work ] || { echo 'Permission denied (publickey).' >&2; exit 255; }
echo "$*" >> '${log}'
for command; do :; done
cd '${base}' && eval "exec $command"`,
    );
    await writeFile(
      join(base, ".gitconfig"),
      `[core]\n  sshCommand = '${ssh}' home\n[includeIf "${condition()}"]\n  path = work.inc\n`,
    );
    await writeFile(join(base, "work.inc"), `[core]\n  sshCommand = '${ssh}' work\n`);
    await mkdir(join(base, "work"));
    const destination = join(base, "work/demo");

    expect(await run(machineGit().clone("git@git.example:org/demo.git", destination))).toBe(
      destination,
    );
    expect(await readFile(join(destination, ".git/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    expect(await readFile(log, "utf8")).toStartWith("work -o BatchMode=yes ");
  });

  test("a cancel stops Git, removes the files of the clone, and frees its destination", async () => {
    const started = join(base, "started");
    // Git waits for the server on the open output of SSH and holds its input open. So `cat` ends
    // only with Git.
    const ssh = await fakeSsh(`: > '${started}'; exec cat`);
    const git = machineGit({ GIT_SSH_COMMAND: `'${ssh}'` });
    const destination = join(base, "checkout");
    const clone = run(git.clone("git@git.example:org/demo.git", destination)).then(
      () => "cloned",
      String,
    );
    while (!(await Bun.file(started).exists())) await Bun.sleep(5);
    expect(await readdir(destination)).toContain(".git");
    await writeFile(join(base, "other"), "kept");

    expect(await run(git.cancelClone(destination))).toBe(true);
    expect((await readdir(base)).sort()).toEqual(["other", "ssh", "started"]);
    expect(await clone).toContain("The clone was cancelled.");
    expect(await run(git.cancelClone(destination))).toBe(false);
  });
});
