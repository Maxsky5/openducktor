import path from "node:path";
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

const managedRoot = path.resolve(path.sep, "managed");
const managedWorktrees = path.join(managedRoot, "worktrees");
const realWorktrees = path.resolve(path.sep, "real", "worktrees");
const repoRoot = path.resolve(path.sep, "repo");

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
    exists: (targetPath: string) => Effect.sync(() => existing.has(targetPath)),
    canonicalize: (targetPath: string) =>
      Effect.succeed(targetPath.replace(managedWorktrees, realWorktrees)),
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
  test("releases deduplicated path candidates across all adapters before git.removeWorktree", async () => {
    const calls: string[] = [];
    const worktreePath = path.join(managedWorktrees, "chat-1");
    const canonicalPath = path.join(realWorktrees, "chat-1");
    const wrapped = withWorktreeDirectoryRelease({
      ...basePorts(calls),
      adapterRegistry: {
        list: () => [
          fakeAdapter("rt-1", (directory) =>
            Effect.sync(() => {
              calls.push(`release:rt-1:${directory}`);
            }),
          ),
          fakeAdapter("rt-2", (directory) =>
            Effect.sync(() => {
              calls.push(`release:rt-2:${directory}`);
            }),
          ),
        ],
      },
    });

    await Effect.runPromise(wrapped.git.removeWorktree(repoRoot, worktreePath, true));

    const gitIndex = calls.indexOf(`git.removeWorktree:${repoRoot}|${worktreePath}|true`);
    expect(gitIndex).toBeGreaterThan(0);
    expect(calls.slice(0, gitIndex).sort()).toEqual(
      [
        `release:rt-1:${worktreePath}`,
        `release:rt-1:${canonicalPath}`,
        `release:rt-2:${worktreePath}`,
        `release:rt-2:${canonicalPath}`,
      ].sort(),
    );
  });

  test("propagates adapter directory-release errors in the Effect error channel instead of proceeding", async () => {
    const calls: string[] = [];
    const worktreePath = path.join(managedWorktrees, "chat-fail");
    const wrapped = withWorktreeDirectoryRelease({
      ...basePorts(calls),
      adapterRegistry: {
        list: () => [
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
    });

    const failure = await Effect.runPromise(
      Effect.flip(wrapped.git.removeWorktree(repoRoot, worktreePath, true)),
    );
    expect(failure.message).toContain("cannot evict");
    expect(calls).toEqual([]);
  });

  test("resolves relative worktree paths against repoPath without forwarding the raw relative path", async () => {
    const calls: string[] = [];
    const relativeWorktree = path.join("worktrees", "chat-rel");
    const effectivePath = path.join(managedRoot, relativeWorktree);
    const canonicalPath = path.join(realWorktrees, "chat-rel");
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
    });

    await Effect.runPromise(wrapped.git.removeWorktree(managedRoot, relativeWorktree, true));

    const gitIndex = calls.indexOf(`git.removeWorktree:${managedRoot}|${relativeWorktree}|true`);
    expect(gitIndex).toBeGreaterThan(0);
    expect(calls.slice(0, gitIndex).sort()).toEqual(
      [`release:${effectivePath}`, `release:${canonicalPath}`].sort(),
    );
  });

  test("skips releasing in removePathIfPresent when the folder is already gone and releases when it still exists", async () => {
    const calls: string[] = [];
    const gonePath = path.join(managedWorktrees, "gone");
    const leftoverPath = path.join(managedWorktrees, "leftover");
    const canonicalLeftover = path.join(realWorktrees, "leftover");
    const existing = new Set<string>([leftoverPath]);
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
    });

    await Effect.runPromise(wrapped.worktreeFiles.removePathIfPresent(gonePath));
    expect(calls).toEqual([`worktreeFiles.removePathIfPresent:${gonePath}`]);

    calls.length = 0;
    await Effect.runPromise(wrapped.worktreeFiles.removePathIfPresent(leftoverPath));
    expect(calls[calls.length - 1]).toBe(`worktreeFiles.removePathIfPresent:${leftoverPath}`);
    expect(calls.slice(0, -1).sort()).toEqual(
      [`release:${leftoverPath}`, `release:${canonicalLeftover}`].sort(),
    );
  });

  test("releases the alias working directory during preparation before git removal runs", async () => {
    const calls: string[] = [];
    const aliasPath = path.resolve(path.sep, "alias", "chat");
    const realChatPath = path.join(realWorktrees, "chat");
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
    });

    const alias = await Effect.runPromise(
      wrapped.worktreeFiles.prepareWorktreeAliasRemoval(aliasPath, realChatPath),
    );
    await Effect.runPromise(wrapped.git.removeWorktree(repoRoot, realChatPath, true));
    await Effect.runPromise(alias.remove);
    expect(calls).toEqual([
      `release:${aliasPath}`,
      `release:${realChatPath}`,
      `git.removeWorktree:${repoRoot}|${realChatPath}|true`,
      `alias.remove:${aliasPath}`,
    ]);
  });
});
