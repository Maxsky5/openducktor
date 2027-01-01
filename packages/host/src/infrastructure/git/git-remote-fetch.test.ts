import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { GitCommandRunner } from "./git-command-runner";
import {
  remoteFetchRefspecsCoverMapping,
  remoteFetchRefspecsMapBranch,
  resolveRemoteFetchSourceRef,
} from "../../domain/git/git-fetch-refspecs";
import { fetchRemote, fetchRemoteTargetRef, readRemoteFetchRefspecs } from "./git-remote-fetch";

type RunnerCall = { args: string[]; env: Readonly<Record<string, string>> | undefined };

/** The Git config of the test repository, by lowercase key. */
type SshConfig = { "core.sshcommand"?: string; "ssh.variant"?: string };

const createRunner = (config: SshConfig) => {
  const calls: RunnerCall[] = [];
  const runner: GitCommandRunner = (_cwd, args, options) =>
    Effect.sync(() => {
      calls.push({ args, env: options?.env });
      if (args[0] === "config") {
        const lines = Object.entries(config).map(([key, value]) => `${key} ${value}\n`);
        // `git config --get-regexp` exits with 1 when no key matches.
        return lines.length === 0
          ? { ok: false, stdout: "", stderr: "", exitCode: 1 }
          : { ok: true, stdout: lines.join(""), stderr: "", exitCode: 0 };
      }
      return { ok: true, stdout: "", stderr: "", exitCode: 0 };
    });
  return { runner, calls };
};

const fetchEnv = async (env: NodeJS.ProcessEnv, config: SshConfig = {}) => {
  const { runner, calls } = createRunner(config);
  const output = await Effect.runPromise(fetchRemote(runner, env, "/repo", "origin"));
  const fetchCall = calls.find((call) => call.args[0] === "fetch");
  return { fetchCall, calls, output };
};

describe("remote fetch without prompts", () => {
  test("fetches every branch of the remote and turns off every credential prompt", async () => {
    const { fetchCall, output } = await fetchEnv({});

    expect(fetchCall?.args).toEqual([
      "fetch",
      "--prune",
      "--no-write-fetch-head",
      "--end-of-options",
      "origin",
    ]);
    expect(output).toBe("Fetched origin");
    expect(fetchCall?.env).toEqual({
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
      LC_ALL: "C",
    });
  });

  test("keeps the SSH command that Git would use, in Git's order", async () => {
    const sshCommand = async (env: NodeJS.ProcessEnv, config: SshConfig = {}) =>
      (await fetchEnv(env, config)).fetchCall?.env?.GIT_SSH_COMMAND;
    const config = { "core.sshcommand": "ssh -p 2222" };

    expect(await sshCommand({ GIT_SSH_COMMAND: "ssh -i key", GIT_SSH: "/bin/plink" }, config)).toBe(
      "ssh -i key -o BatchMode=yes",
    );
    expect(await sshCommand({ GIT_SSH: "/bin/plink" }, config)).toBe(
      "ssh -p 2222 -o BatchMode=yes",
    );
    expect(await sshCommand({ GIT_SSH: "/opt/my ssh" })).toBe("'/opt/my ssh' -o BatchMode=yes");
  });

  test("stops the prompts with the option of the program variant", async () => {
    const sshCommand = async (env: NodeJS.ProcessEnv, config: SshConfig = {}) =>
      (await fetchEnv(env, config)).fetchCall?.env?.GIT_SSH_COMMAND;

    expect(await sshCommand({ GIT_SSH: "C:\\Program Files\\PuTTY\\plink.exe" })).toBe(
      "'C:\\Program Files\\PuTTY\\plink.exe' -batch",
    );
    expect(await sshCommand({}, { "core.sshcommand": '"/usr/bin/plink" -v' })).toBe(
      '"/usr/bin/plink" -v -batch',
    );
    // Git adds `-batch` itself for TortoisePlink, and a simple program takes no options.
    expect(await sshCommand({ GIT_SSH: "/opt/TortoisePlink.exe" })).toBe(
      "'/opt/TortoisePlink.exe'",
    );
    expect(await sshCommand({ GIT_SSH: "/opt/wrapper" }, { "ssh.variant": "simple" })).toBe(
      "'/opt/wrapper'",
    );
    expect(await sshCommand({ GIT_SSH: "/opt/wrapper", GIT_SSH_VARIANT: "putty" })).toBe(
      "'/opt/wrapper' -batch",
    );
    // Git maps an unknown variant name to ssh.
    expect(await sshCommand({ GIT_SSH: "/bin/plink", GIT_SSH_VARIANT: "openssh" })).toBe(
      "'/bin/plink' -o BatchMode=yes",
    );
  });

  test("an environment SSH command and variant need no config read", async () => {
    const { calls } = await fetchEnv({ GIT_SSH_COMMAND: "ssh", GIT_SSH_VARIANT: "ssh" });

    expect(calls.map((call) => call.args[0])).toEqual(["fetch"]);
  });

  test("a failed fetch names the remote and gives the Git output", async () => {
    const runner: GitCommandRunner = (_cwd, args) =>
      Effect.succeed(
        args[0] === "fetch"
          ? { ok: false, stdout: "", stderr: "Permission denied (publickey).", exitCode: 128 }
          : { ok: false, stdout: "", stderr: "", exitCode: 1 },
      );

    await expect(Effect.runPromise(fetchRemote(runner, {}, "/repo", "origin"))).rejects.toThrow(
      "git fetch origin failed: Permission denied (publickey).",
    );
  });

  test("target-branch fetch updates one branch without pruning and reports missing remote refs", async () => {
    const calls: RunnerCall[] = [];
    let failMessage: string | null = null;
    const runner: GitCommandRunner = (_cwd, args, options) =>
      Effect.sync(() => {
        calls.push({ args, env: options?.env });
        if (args[0] === "config") {
          return { ok: false, stdout: "", stderr: "", exitCode: 1 };
        }
        if (failMessage !== null) {
          return { ok: false, stdout: "", stderr: failMessage, exitCode: 128 };
        }
        return { ok: true, stdout: "", stderr: "", exitCode: 0 };
      });

    const fetched = await Effect.runPromise(
      fetchRemoteTargetRef(
        runner,
        {},
        "/repo",
        "origin",
        "refs/heads/main",
        "refs/remotes/origin/stable",
      ),
    );
    expect(fetched).toEqual({ outcome: "fetched", output: "Fetched origin refs/heads/main" });
    expect(calls.find((call) => call.args[0] === "fetch")?.args).toEqual([
      "fetch",
      "--no-write-fetch-head",
      "--refmap=",
      "--end-of-options",
      "origin",
      "+refs/heads/main:refs/remotes/origin/stable",
    ]);
    expect(calls.find((call) => call.args[0] === "fetch")?.env?.LC_ALL).toBe("C");

    failMessage = "fatal: couldn't find remote ref refs/heads/main\n";
    const missing = await Effect.runPromise(
      fetchRemoteTargetRef(
        runner,
        {},
        "/repo",
        "origin",
        "refs/heads/main",
        "refs/remotes/origin/stable",
      ),
    );
    expect(missing).toEqual({ outcome: "missing" });

    failMessage = "Permission denied (publickey).\n";
    await expect(
      Effect.runPromise(
        fetchRemoteTargetRef(
          runner,
          {},
          "/repo",
          "origin",
          "refs/heads/main",
          "refs/remotes/origin/stable",
        ),
      ),
    ).rejects.toThrow("git fetch origin failed: Permission denied (publickey).");
  });

  test("reads configured fetch refspecs and evaluates branch coverage including negatives", async () => {
    const runner: GitCommandRunner = (_cwd, args) =>
      Effect.succeed(
        args[2] === "remote.origin.fetch"
          ? {
              ok: true,
              stdout:
                "+refs/heads/main:refs/remotes/origin/main\n+refs/pull/*/head:refs/remotes/origin/pr/*\n",
              stderr: "",
              exitCode: 0,
            }
          : { ok: false, stdout: "", stderr: "", exitCode: 1 },
      );

    expect(await Effect.runPromise(readRemoteFetchRefspecs(runner, "/repo", "origin"))).toEqual([
      "+refs/heads/main:refs/remotes/origin/main",
      "+refs/pull/*/head:refs/remotes/origin/pr/*",
    ]);
    expect(await Effect.runPromise(readRemoteFetchRefspecs(runner, "/repo", "other"))).toEqual([]);

    expect(
      remoteFetchRefspecsMapBranch(["+refs/heads/*:refs/remotes/origin/*"], "origin", "beta"),
    ).toBe(true);
    expect(
      remoteFetchRefspecsMapBranch(
        ["+refs/heads/*:refs/remotes/origin/*"],
        "origin",
        "fix/$$-price",
      ),
    ).toBe(true);
    expect(
      remoteFetchRefspecsMapBranch(
        ["+refs/heads/*:refs/remotes/origin/*"],
        "origin",
        "fix/$&-escape",
      ),
    ).toBe(true);
    expect(
      remoteFetchRefspecsMapBranch(
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/pull/*/head:refs/remotes/origin/pr/*"],
        "origin",
        "beta",
      ),
    ).toBe(true);
    // Upstream mapping ignores negative fetch exclusions, while fetch coverage still respects them.
    expect(
      remoteFetchRefspecsMapBranch(
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/odt/*"],
        "origin",
        "odt/task-1",
      ),
    ).toBe(true);
    expect(
      remoteFetchRefspecsCoverMapping(
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/beta"],
        "refs/heads/beta",
        "refs/remotes/origin/beta",
      ),
    ).toBe(false);
    expect(
      remoteFetchRefspecsMapBranch(
        ["+refs/heads/main:refs/remotes/origin/main", "+refs/pull/*/head:refs/remotes/origin/pr/*"],
        "origin",
        "beta",
      ),
    ).toBe(false);
    expect(
      remoteFetchRefspecsMapBranch(
        [
          "+refs/heads/main:refs/remotes/origin/main",
          "+refs/heads/odt/*:refs/remotes/origin/odt/*",
        ],
        "origin",
        "odt/task-1",
      ),
    ).toBe(true);
    expect(
      remoteFetchRefspecsCoverMapping(
        ["+refs/heads/main:refs/remotes/origin/stable"],
        "refs/heads/main",
        "refs/remotes/origin/stable",
      ),
    ).toBe(true);
    expect(
      remoteFetchRefspecsCoverMapping(
        ["+refs/heads/main:refs/remotes/origin/stable"],
        "refs/heads/stable",
        "refs/remotes/origin/stable",
      ),
    ).toBe(false);
    expect(
      resolveRemoteFetchSourceRef(
        ["+refs/heads/main:refs/remotes/origin/stable"],
        "refs/remotes/origin/stable",
      ),
    ).toBe("refs/heads/main");
    expect(
      resolveRemoteFetchSourceRef(
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/main:refs/remotes/origin/stable"],
        "refs/remotes/origin/stable",
      ),
    ).toBe("refs/heads/main");
    expect(
      resolveRemoteFetchSourceRef(
        ["+refs/heads/release/*:refs/remotes/origin/stable/*"],
        "refs/remotes/origin/stable/v1",
      ),
    ).toBe("refs/heads/release/v1");
    expect(
      resolveRemoteFetchSourceRef(
        ["+HEAD:refs/remotes/origin/default"],
        "refs/remotes/origin/default",
      ),
    ).toBe("HEAD");
    expect(
      remoteFetchRefspecsCoverMapping(
        ["+HEAD:refs/remotes/origin/default"],
        "HEAD",
        "refs/remotes/origin/default",
      ),
    ).toBe(true);
  });
});
