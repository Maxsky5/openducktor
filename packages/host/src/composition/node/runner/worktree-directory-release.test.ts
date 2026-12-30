import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import {
  createAgentSessionRuntimeAdapterTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { withWorktreeDirectoryRelease } from "./worktree-directory-release";

const fakeAdapter = (
  runtimeId: string,
  releaseDirectory: (directory: string) => Effect.Effect<void, HostOperationError>,
) =>
  createAgentSessionRuntimeAdapterTestDouble(
    { runtimeId, runtimeKind: "opencode", runtimeProfileId: "opencode" },
    { releaseDirectory },
  );

const basePorts = (calls: string[], existing = new Set<string>()) => ({
  git: createGitPortTestDouble({
    removeWorktree: (repoPath: string, worktreePath: string, force: boolean) =>
      Effect.sync(() => {
        calls.push(`git.removeWorktree:${repoPath}|${worktreePath}|${String(force)}`);
      }),
  }),
  filesystem: createFilesystemPortTestDouble({
    exists: (path: string) => Effect.sync(() => existing.has(path)),
    canonicalize: (path: string) =>
      Effect.succeed(path.replace("/managed/worktrees/", "/real/worktrees/")),
  }),
  worktreeFiles: createWorktreeFilePortTestDouble({
    removePathIfPresent: (inputPath: string) =>
      Effect.sync(() => {
        calls.push(`worktreeFiles.removePathIfPresent:${inputPath}`);
      }),
    prepareWorktreeAliasRemoval: (workingDirectory: string, _worktreePath: string) =>
      Effect.succeed({
        remove: Effect.sync(() => {
          calls.push(`alias.remove:${workingDirectory}`);
        }),
      }),
  }),
});

describe("withWorktreeDirectoryRelease", () => {
  test("releases deduplicated path candidates across all adapters before git.removeWorktree and logs adapter failures without blocking", async () => {
    const calls: string[] = [];
    const reported: string[] = [];
    const ports = basePorts(calls);
    const wrapped = withWorktreeDirectoryRelease({
      ...ports,
      adapterRegistry: {
        list: () => [
          fakeAdapter("rt-ok", (directory) =>
            Effect.sync(() => {
              calls.push(`release:rt-ok:${directory}`);
            }),
          ),
          fakeAdapter("rt-fail", (directory) =>
            Effect.fail(
              new HostOperationError({
                operation: "test.release",
                message: `cannot evict ${directory}`,
              }),
            ),
          ),
        ],
      },
      reportFailure: (failure) =>
        Effect.sync(() => {
          reported.push(failure.message);
        }),
    });

    await Effect.runPromise(wrapped.git.removeWorktree("/repo", "/managed/worktrees/chat-1", true));

    const gitIndex = calls.indexOf("git.removeWorktree:/repo|/managed/worktrees/chat-1|true");
    expect(gitIndex).toBeGreaterThan(0);
    expect(calls.slice(0, gitIndex).sort()).toEqual([
      "release:rt-ok:/managed/worktrees/chat-1",
      "release:rt-ok:/real/worktrees/chat-1",
    ]);
    expect(reported).toHaveLength(2);
  });

  test("resolves relative worktree paths against repoPath without forwarding the raw relative path", async () => {
    const calls: string[] = [];
    const wrapped = withWorktreeDirectoryRelease({
      ...basePorts(calls),
      adapterRegistry: {
        list: () => [
          fakeAdapter("rt-1", (directory) =>
            Effect.sync(() => {
              calls.push(`release:${directory}`);
            }),
          ),
        ],
      },
      reportFailure: () => Effect.void,
    });

    await Effect.runPromise(wrapped.git.removeWorktree("/managed", "worktrees/chat-rel", true));

    const gitIndex = calls.indexOf("git.removeWorktree:/managed|worktrees/chat-rel|true");
    expect(gitIndex).toBeGreaterThan(0);
    expect(calls.slice(0, gitIndex).sort()).toEqual([
      "release:/managed/worktrees/chat-rel",
      "release:/real/worktrees/chat-rel",
    ]);
  });

  test("skips releasing in removePathIfPresent when the folder is already gone and releases when it still exists", async () => {
    const calls: string[] = [];
    const existing = new Set<string>(["/managed/worktrees/leftover"]);
    const wrapped = withWorktreeDirectoryRelease({
      ...basePorts(calls, existing),
      adapterRegistry: {
        list: () => [
          fakeAdapter("rt-1", (directory) =>
            Effect.sync(() => {
              calls.push(`release:${directory}`);
            }),
          ),
        ],
      },
      reportFailure: () => Effect.void,
    });

    await Effect.runPromise(wrapped.worktreeFiles.removePathIfPresent("/managed/worktrees/gone"));
    expect(calls).toEqual(["worktreeFiles.removePathIfPresent:/managed/worktrees/gone"]);

    calls.length = 0;
    await Effect.runPromise(
      wrapped.worktreeFiles.removePathIfPresent("/managed/worktrees/leftover"),
    );
    expect(calls[calls.length - 1]).toBe(
      "worktreeFiles.removePathIfPresent:/managed/worktrees/leftover",
    );
    expect(calls.slice(0, -1).sort()).toEqual([
      "release:/managed/worktrees/leftover",
      "release:/real/worktrees/leftover",
    ]);
  });

  test("releases the alias working directory during preparation before git removal runs", async () => {
    const calls: string[] = [];
    const wrapped = withWorktreeDirectoryRelease({
      ...basePorts(calls),
      adapterRegistry: {
        list: () => [
          fakeAdapter("rt-1", (directory) =>
            Effect.sync(() => {
              calls.push(`release:${directory}`);
            }),
          ),
        ],
      },
      reportFailure: () => Effect.void,
    });

    const alias = await Effect.runPromise(
      wrapped.worktreeFiles.prepareWorktreeAliasRemoval("/alias/chat", "/real/worktrees/chat"),
    );
    await Effect.runPromise(wrapped.git.removeWorktree("/repo", "/real/worktrees/chat", true));
    await Effect.runPromise(alias.remove);
    expect(calls).toEqual([
      "release:/alias/chat",
      "release:/real/worktrees/chat",
      "git.removeWorktree:/repo|/real/worktrees/chat|true",
      "alias.remove:/alias/chat",
    ]);
  });
});
