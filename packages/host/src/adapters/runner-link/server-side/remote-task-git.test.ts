import { testSyncTargets } from "../../../test-support/task-sync-targets";
import { afterEach, describe, expect, test } from "bun:test";
import type { DirectMergeRecord, TaskDirectMergeCompleteIntent } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type {
  BoundGitPublication,
  MachineGitPort,
  GitPublicationProgress,
  GitRefTip,
} from "../../../ports/git-port";
import { GitPublicationError } from "../../../ports/git-publication-error";
import type { TaskPublicationState } from "../../../ports/task-git-port";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createRunnerStoreTestPorts } from "../../../test-support/runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
} from "../../../test-support/service-test-doubles";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import { createRemoteTaskGit, createRemoteTaskMergeGit } from "./remote-task-git";
import { createTaskMergeDetectionService } from "../../../application/tasks/merge-detection/task-merge-detection-service";
import { localRepoSettingsRead } from "../../../application/workspaces/shared-repo-settings-reads";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const openLink = async (git: Partial<MachineGitPort>) => {
  const branchClaims = createTaskBranchClaimsTestDouble({
    list: ({ workspaceId }) =>
      Effect.succeed(
        workspaceId === "repo" ? [{ taskId: "task-1", branchClaims: ["odt/task-1"] }] : [],
      ),
  });
  const link = await openRunnerCoreLink({
    git: createGitPortTestDouble(git),
    filesystem: createFilesystemPortTestDouble({ exists: () => Effect.succeed(true) }),
    // The runner has no checkout of workspace `repo`, so it uses the default worktree base.
    paths: createMachinePathsTestDouble({
      defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
      join: (...parts) => parts.join("/"),
    }),
    store: createRunnerStoreTestPorts({ taskBranchClaims: branchClaims }),
  });
  links.push(link);
  return {
    taskGit: createRemoteTaskGit(link.runner),
    mergeGit: createRemoteTaskMergeGit(link.runner),
  };
};

const target: BoundGitPublication = {
  repoPath: "/repo",
  sourceRef: "refs/heads/main",
  sourceOid: "a".repeat(40),
  remote: "origin",
  targetRef: "refs/heads/main",
  endpoints: [{ identity: "one", label: "/one.git", url: "/one.git" }],
};
const merge: DirectMergeRecord = {
  method: "merge_commit",
  sourceBranch: "odt/task-1",
  targetBranch: { remote: "origin", branch: "main" },
  mergedAt: "2026-10-13T12:00:00Z",
};
const intent: Pick<TaskDirectMergeCompleteIntent, "publicationConsent"> = {
  publicationConsent: {
    expectedMerge: merge,
    expectedPublication: {
      sourceOid: target.sourceOid,
      remote: target.remote,
      targetRef: target.targetRef,
      destinations: [{ identity: "one", label: "/one.git" }],
    },
  },
};
const refused: GitPublicationProgress = {
  sourceOid: target.sourceOid,
  targetRef: target.targetRef,
  destinations: [{ identity: "one", outcome: "refused" }],
};

/** The Git port of a checkout whose target branch keeps the merge and is not published yet. */
const publicationGit = (push: MachineGitPort["pushBoundPublication"]): Partial<MachineGitPort> => {
  let published = false;
  return {
    getCurrentBranch: () =>
      Effect.succeed({ name: "main", detached: false, revision: target.sourceOid }),
    readPublicationTarget: () => Effect.succeed(target),
    isMergeIncluded: () => Effect.succeed(true),
    inspectPublication: () =>
      Effect.succeed([{ destinationIdentity: "one", oid: published ? target.sourceOid : null }]),
    pushBoundPublication: (workingDir, input) =>
      push(workingDir, input).pipe(Effect.tap(() => Effect.sync(() => (published = true)))),
  };
};

const tip = (ref: string, oid: string, treeOid = `${oid}-tree`): GitRefTip => ({
  ref,
  oid,
  treeOid,
  worktreePath: null,
});

describe("remote task Git steps", () => {
  test("publishes and gives the server the publication state", async () => {
    const pushes: string[][] = [];
    const { taskGit } = await openLink(
      publicationGit((_workingDir, input) =>
        Effect.sync(() => {
          pushes.push(input.destinationIdentities);
          return { ...refused, destinations: [{ identity: "one", outcome: "confirmed" }] };
        }),
      ),
    );
    const state: TaskPublicationState = {};

    await Effect.runPromise(
      taskGit.completePublication({
        repoPath: "/repo",
        intent,
        merge,
        appliedTargetOid: target.sourceOid,
        state,
      }),
    );

    expect(pushes).toEqual([["one"]]);
    expect(state).toEqual({
      publication: target,
      progress: { ...refused, destinations: [{ identity: "one", outcome: "confirmed" }] },
    });
  });

  test("gives the server the publication progress of a failed push", async () => {
    const { taskGit } = await openLink(
      publicationGit(() => Effect.fail(new GitPublicationError("The remote refused.", refused))),
    );
    const state: TaskPublicationState = {};

    const error = await Effect.runPromise(
      Effect.flip(
        taskGit.completePublication({
          repoPath: "/repo",
          intent,
          merge,
          appliedTargetOid: target.sourceOid,
          state,
        }),
      ),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error.message).toBe("The remote refused.");
    expect(state).toEqual({ publication: target, progress: refused });
  });

  test("runs a merge detection pass with a local target on the runner", async () => {
    const { mergeGit } = await openLink({
      canonicalizePath: (path) => Effect.succeed(path),
      listRefTips: (_repoPath, patterns) =>
        Effect.succeed(
          patterns[0] === "refs/heads/"
            ? [tip("refs/heads/odt/task-1", "branch-1")]
            : [tip("refs/heads/main", "target-1", "merged-tree")],
        ),
      readReflogs: (_repoPath, refs) =>
        Effect.succeed(new Map(refs.map((ref) => [ref, [{ oid: "x", subject: "commit: work" }]]))),
      countCommitsAhead: (_repoPath, _base, patterns) =>
        Effect.succeed(new Map(patterns.map((pattern) => [pattern, 1]))),
      mergeTreeOids: (_repoPath, pairs) => Effect.succeed(pairs.map(() => "merged-tree")),
    });
    const service = createTaskMergeDetectionService({
      syncTargets: testSyncTargets,
      taskStore: {
        listMergeCandidates: () =>
          Effect.succeed([
            {
              id: "task-1",
              status: "human_review",
              runnerId: TEST_RUNNER_ID,
              pendingRunnerId: null,
              targetBranch: { branch: "main" },
            },
          ]),
        listDirectMergeTaskIds: () => Effect.succeed([]),
      },
      mergeGit,
      remoteFetch: { fetch: () => Effect.die(new Error("A local target needs no fetch.")) },
      workspaceSettingsService: {
        readRepoSettings: () =>
          Effect.succeed(
            localRepoSettingsRead(
              repoConfigFixture({
                checkouts: [
                  {
                    runnerId: TEST_RUNNER_ID,
                    checkout: { repoPath: "/repo", worktreeBasePath: "/w" },
                  },
                ],
              }),
            ),
          ),
        getWorkspaceCatalog: () => Effect.die(new Error("A scheduled pass reads no catalog.")),
      },
      publish: () => {},
      logger: { error: () => Effect.void },
    });

    const snapshot = await Effect.runPromise(service.runPass({ workspaceId: "repo" }));

    expect(snapshot.tasks.map((status) => status.result.kind)).toEqual(["merged"]);
  });
});
