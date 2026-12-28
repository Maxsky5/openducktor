import { describe, expect, test } from "bun:test";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";
import { createTaskCardFixture } from "../agent-studio-test-utils";
import {
  createBuildToolsSnapshotFixture,
  createGitActionsFixture,
} from "../shell/agents-page-build-tools.test-support";
import { buildAgentsPageDiffModel } from "./use-agents-page-right-panel-model";

describe("buildAgentsPageDiffModel", () => {
  const createPullRequestDetectionArgs = () => ({
    workspaceId: "workspace-1",
    subjectKey: "task-24",
    buildToolsSnapshot: createBuildToolsSnapshotFixture(),
    gitActions: createGitActionsFixture(null),
    selectedTask: createTaskCardFixture({
      id: "task-24",
      status: "human_review",
      agentWorkflows: {
        spec: { required: false, canSkip: true, available: true, completed: true },
        planner: { required: false, canSkip: true, available: true, completed: true },
        build: { required: true, canSkip: false, available: true, completed: true },
        qa: { required: false, canSkip: true, available: false, completed: true },
      },
    }),
    detectingPullRequestTaskIds: new Set<string>(),
    onDetectPullRequest: () => {},
  });

  test("hides unsupported Pull Request detection", () => {
    expect(
      buildAgentsPageDiffModel({
        ...createPullRequestDetectionArgs(),
        gitProviderContext: null,
      }).onDetectPullRequest,
    ).toBeUndefined();
  });

  test("shows detection progress for each task when several detections run", () => {
    const args = createPullRequestDetectionArgs();
    const busyTaskIds = new Set(["task-12", "task-24"]);
    for (const [taskId, isBusy] of [
      ["task-12", true],
      ["task-24", true],
      ["task-36", false],
    ] as const) {
      const model = buildAgentsPageDiffModel({
        ...args,
        selectedTask: { ...args.selectedTask, id: taskId },
        gitProviderContext: createGitProviderContextFixture(),
        detectingPullRequestTaskIds: busyTaskIds,
      });
      expect(Boolean(model.isDetectingPullRequest)).toBe(isBusy);
    }
  });

  test("carries the provider health error for supported Pull Request detection", () => {
    const common = {
      ...createPullRequestDetectionArgs(),
      gitProviderContext: createGitProviderContextFixture({ available: false }),
    };

    expect(buildAgentsPageDiffModel(common)).toMatchObject({
      onDetectPullRequest: expect.any(Function),
      detectPullRequestDisabledReason: "Sign in to GitHub CLI.",
    });
  });

  test("carries the provider read error for supported Pull Request detection", () => {
    const diffModel = buildAgentsPageDiffModel({
      ...createPullRequestDetectionArgs(),
      gitProviderContext: createGitProviderContextFixture(),
      gitProviderReadError: "Could not load the current Git provider: connection failed",
    });

    expect(diffModel).toMatchObject({
      onDetectPullRequest: expect.any(Function),
      detectPullRequestDisabledReason: "Could not load the current Git provider: connection failed",
    });
  });

  test("keeps Pull Request detection visible when the initial provider read fails", () => {
    const diffModel = buildAgentsPageDiffModel({
      ...createPullRequestDetectionArgs(),
      gitProviderReadError: "Could not load the current Git provider: connection failed",
    });

    expect(diffModel).toMatchObject({
      onDetectPullRequest: expect.any(Function),
      detectPullRequestDisabledReason: "Could not load the current Git provider: connection failed",
    });
  });

  test("hides unsupported Pull Request detection when the provider refresh fails", () => {
    const diffModel = buildAgentsPageDiffModel({
      ...createPullRequestDetectionArgs(),
      gitProviderContext: createGitProviderContextFixture({ supportsPullRequests: false }),
      gitProviderReadError: "Could not load the current Git provider: connection failed",
    });

    expect(diffModel.onDetectPullRequest).toBeUndefined();
  });
});
