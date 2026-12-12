import { specPlanBuildPromptKey, rolePromptKey } from "@openducktor/workflows/test-support";
import { describe, expect, test } from "bun:test";
import type { SettingsSnapshot } from "@openducktor/contracts";
import { useState } from "react";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { useSettingsModalDraftActions } from "./use-settings-modal-draft-actions";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HarnessArgs = {
  selectedWorkspaceId: string | null;
  initialSnapshot: SettingsSnapshot;
};

const createInitialSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    workspaces: {
      "repo-a": {
        workspaceId: "repo-a",
        workspaceName: "Repo A",
        checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo-a", worktreeBasePath: "/tmp/a" },
        branchPrefix: "obp",
        defaultModel: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "",
          profileId: "",
        },
        defaultTargetBranch: { remote: "origin", branch: "main" },
        git: {},
        hooks: { beforeWorktreeRemoval: [] },
        actions: { items: [], defaultActionId: null },
        worktreeCopyPaths: [],
        promptOverrides: {},
        promptAppends: {},
        agentDefaults: {},
      },
    },
  });

const useDraftActionsHarness = ({ selectedWorkspaceId, initialSnapshot }: HarnessArgs) => {
  const [snapshotDraft, setSnapshotDraft] = useState<SettingsSnapshot | null>(initialSnapshot);
  const actions = useSettingsModalDraftActions({
    selectedWorkspaceId,
    setSnapshotDraft,
  });
  return {
    snapshotDraft,
    ...actions,
  };
};

const createHookHarness = (initialProps: HarnessArgs) =>
  createSharedHookHarness(useDraftActionsHarness, initialProps);

describe("useSettingsModalDraftActions", () => {
  test("updates selected repo config and prompt layers", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateSelectedRepoConfig((repo) => ({
        ...repo,
        branchPrefix: "feature/",
      }));
      state.updateRepoPromptLayers((layers) => ({
        ...layers,
        overrides: {
          ...layers.overrides,
          [specPlanBuildPromptKey("messages.spec_start")]: {
            template: "custom",
            baseVersion: 2,
            enabled: true,
          },
        },
      }));
      state.updateGlobalPromptLayers((layers) => ({
        ...layers,
        appends: { ...layers.appends, [rolePromptKey("spec")]: { text: "more", enabled: true } },
      }));
    });

    const snapshot = harness.getLatest().snapshotDraft;
    expect(snapshot?.workspaces["repo-a"]?.branchPrefix).toBe("feature/");
    expect(
      snapshot?.workspaces["repo-a"]?.promptOverrides[specPlanBuildPromptKey("messages.spec_start")]
        ?.template,
    ).toBe("custom");
    expect(snapshot?.globalPromptAppends[rolePromptKey("spec")]).toEqual({
      text: "more",
      enabled: true,
    });

    await harness.unmount();
  });

  test("updates global general settings", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateGlobalGeneralSettings((general) => ({
        ...general,
        openAgentStudioTabOnBackgroundSessionStart: false,
      }));
    });

    expect(harness.getLatest().snapshotDraft?.general).toEqual({
      openAgentStudioTabOnBackgroundSessionStart: false,
    });

    await harness.unmount();
  });

  test("updates global chat settings without touching unrelated sections", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateGlobalChatSettings((chat) => ({
        ...chat,
        showThinkingMessages: true,
      }));
    });

    const snapshot = harness.getLatest().snapshotDraft;
    expect(snapshot?.chat.showThinkingMessages).toBe(true);
    expect(snapshot?.git.defaultMergeMethod).toBe("merge_commit");
    expect(snapshot?.workspaces["repo-a"]?.branchPrefix).toBe("obp");

    await harness.unmount();
  });

  test("updates global appearance settings without touching unrelated sections", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateGlobalAppearanceSettings((appearance) => ({
        ...appearance,
        horizontalScrollbarVisibility: "show",
      }));
    });

    const snapshot = harness.getLatest().snapshotDraft;
    expect(snapshot?.appearance.horizontalScrollbarVisibility).toBe("show");
    expect(snapshot?.chat.showThinkingMessages).toBe(false);
    expect(snapshot?.workspaces["repo-a"]?.branchPrefix).toBe("obp");

    await harness.unmount();
  });

  test("updates global kanban settings without touching unrelated sections", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateGlobalKanbanSettings((kanban) => ({
        ...kanban,
        doneVisibleDays: 7,
        emptyColumnDisplay: "collapsed",
      }));
    });

    const snapshot = harness.getLatest().snapshotDraft;
    expect(snapshot?.kanban.doneVisibleDays).toBe(7);
    expect(snapshot?.kanban.emptyColumnDisplay).toBe("collapsed");
    expect(snapshot?.chat.showThinkingMessages).toBe(false);

    await harness.unmount();
  });

  test("updates and clears selected role agent defaults", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateSelectedRepoAgentDefault("build", "providerId", "openai");
      state.updateSelectedRepoAgentDefault("build", "modelId", "gpt-5");
      state.updateSelectedRepoAgentDefault("build", "profileId", "builder");
      state.clearSelectedRepoAgentDefault("build");
    });

    const buildDefault =
      harness.getLatest().snapshotDraft?.workspaces["repo-a"]?.agentDefaults.build;
    expect(buildDefault).toBeUndefined();

    await harness.unmount();
  });

  test("updates and clears the selected repository Default Model", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateSelectedRepoDefaultModel("runtimeKind", "codex");
      state.updateSelectedRepoDefaultModel("providerId", "openai");
      state.updateSelectedRepoDefaultModel("modelId", "o3");
      state.updateSelectedRepoDefaultModel("variant", "high");
      state.updateSelectedRepoDefaultModel("profileId", "builder");
    });

    expect(harness.getLatest().snapshotDraft?.workspaces["repo-a"]?.defaultModel).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "o3",
      variant: "high",
      profileId: "builder",
    });

    await harness.run((state) => {
      state.clearSelectedRepoDefaultModel();
    });

    expect(harness.getLatest().snapshotDraft?.workspaces["repo-a"]?.defaultModel).toBeUndefined();

    await harness.unmount();
  });

  test("preserves the inherited repo default runtime when editing role fields", async () => {
    const initialSnapshot = createInitialSnapshot();
    const selectedRepo = initialSnapshot.workspaces["repo-a"];
    if (!selectedRepo) {
      throw new Error("Expected repo-a snapshot fixture");
    }

    initialSnapshot.workspaces["repo-a"] = {
      ...selectedRepo,
    };

    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot,
    });
    await harness.mount();

    await harness.run((state) => {
      state.updateSelectedRepoAgentDefault("planner", "profileId", "planner-agent");
    });

    expect(harness.getLatest().snapshotDraft?.workspaces["repo-a"]?.agentDefaults.planner).toEqual({
      runtimeKind: "opencode",
      providerId: "",
      modelId: "",
      variant: "",
      profileId: "planner-agent",
    });

    await harness.unmount();
  });
});
