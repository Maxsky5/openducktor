import { afterEach, describe, expect, test } from "bun:test";
import {
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_MERGE_TARGET_CAPABILITY,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type { GitMergeBranchRequest, MachineGitPort } from "../../../ports/git-port";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import { createRemoteGitPort } from "./remote-git-port";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const remoteGit = async (overrides: Partial<MachineGitPort>, capabilities: string[] = []) => {
  const link = await openRunnerCoreLink({ git: createGitPortTestDouble(overrides) });
  links.push(link);
  return createRemoteGitPort(link.runner, Effect.succeed(new Set(capabilities)));
};

const mergeRequest = (callbacks: Pick<GitMergeBranchRequest, "onWorkIssued" | "onApplied">) => ({
  sourceBranch: "feature",
  targetBranch: "main",
  method: "merge_commit" as const,
  ...callbacks,
});

describe("remote Git port", () => {
  test("reads the result of the runner Git port", async () => {
    const git = await remoteGit({
      listBranches: (workingDir) =>
        Effect.succeed([
          { name: "main", isCurrent: true, isRemote: false, worktreePath: workingDir },
          { name: "origin/main", isCurrent: false, isRemote: true },
        ]),
    });

    expect(await Effect.runPromise(git.listBranches("/repo"))).toEqual([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: "/repo" },
      { name: "origin/main", isCurrent: false, isRemote: true },
    ]);
  });

  test("checks a branch on the runner, and reports false for a runner without the check", async () => {
    const check = async (capabilities: string[]) => {
      const git = await remoteGit({ isBranchIncluded: () => Effect.succeed(true) }, capabilities);
      return Effect.runPromise(git.isBranchIncluded("/repo", "feature", "a".repeat(40)));
    };

    expect(await check([RUNNER_BRANCH_INCLUDED_CAPABILITY])).toBe(true);
    expect(await check([])).toBe(false);
  });

  test("keeps the class and fields of a typed runner error", async () => {
    const git = await remoteGit({
      getCurrentBranch: (workingDirectory) =>
        Effect.fail(
          new HostValidationError({
            field: "workingDirectory",
            message: `${workingDirectory} is not in a repository.`,
          }),
        ),
    });

    const error = await Effect.runPromise(Effect.flip(git.getCurrentBranch("/tmp/outside")));

    expect(error).toBeInstanceOf(HostValidationError);
    expect(error).toMatchObject({
      field: "workingDirectory",
      message: "/tmp/outside is not in a repository.",
    });
  });

  test("canonicalizes a path with the filesystem of the runner and keeps the Node error code", async () => {
    const git = await remoteGit({});

    const error = await Effect.runPromise(
      Effect.flip(git.canonicalizePath("/missing-odt-remote-git-path")),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error).toMatchObject({ operation: "filesystem.canonicalize" });
    expect(error.cause).toMatchObject({ code: "ENOENT" });
  });

  test("calls the merge callbacks before the merge result", async () => {
    const seen: string[] = [];
    const git = await remoteGit({
      mergeBranch: (_workingDir, request) =>
        Effect.sync(() => {
          request.onWorkIssued?.();
          request.onApplied?.("abc123", "def456");
          return { outcome: "merged" as const, output: "Merged." };
        }),
    });

    const result = await Effect.runPromise(
      git.mergeBranch(
        "/repo",
        mergeRequest({
          onWorkIssued: () => seen.push("work issued"),
          onApplied: (oid, previousOid) => seen.push(`applied ${oid} on ${previousOid}`),
        }),
      ),
    );
    seen.push(`result ${result.outcome}`);

    expect(seen).toEqual(["work issued", "applied abc123 on def456", "result merged"]);
  });

  test("gives the runner only the merge callbacks that the caller gave", async () => {
    let given: string[] = [];
    const git = await remoteGit({
      mergeBranch: (_workingDir, request) =>
        Effect.sync(() => {
          given = Object.keys(request).filter((key) => key.startsWith("on"));
          return { outcome: "up_to_date" as const, output: "Already up to date." };
        }),
    });

    await Effect.runPromise(git.mergeBranch("/repo", mergeRequest({})));
    expect(given).toEqual([]);

    await Effect.runPromise(git.mergeBranch("/repo", mergeRequest({ onApplied: () => {} })));
    expect(given).toEqual(["onApplied"]);
  });

  test.each([
    { capabilities: [RUNNER_MERGE_TARGET_CAPABILITY], given: { localTargetBranch: "main" } },
    { capabilities: [], given: {} },
  ])("sends the local target branch to a runner with $capabilities", async (row) => {
    let received: GitMergeBranchRequest | undefined;
    const git = await remoteGit(
      {
        mergeBranch: (_workingDir, request) =>
          Effect.sync(() => {
            received = request;
            return { outcome: "merged" as const, output: "Merged." };
          }),
      },
      [...row.capabilities],
    );

    await Effect.runPromise(
      git.mergeBranch("/repo", { ...mergeRequest({}), localTargetBranch: "main" }),
    );

    expect(received).toEqual({ ...mergeRequest({}), ...row.given });
  });

  test("reports the merge events also when the merge fails", async () => {
    const seen: string[] = [];
    const git = await remoteGit({
      mergeBranch: (_workingDir, request) =>
        Effect.suspend(() => {
          request.onWorkIssued?.();
          return Effect.fail(new HostOperationError({ operation: "git.merge", message: "Lost." }));
        }),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        git.mergeBranch("/repo", mergeRequest({ onWorkIssued: () => seen.push("work issued") })),
      ),
    );

    expect(seen).toEqual(["work issued"]);
    expect(error).toMatchObject({ _tag: "HostOperationError", message: "Lost." });
  });
});
