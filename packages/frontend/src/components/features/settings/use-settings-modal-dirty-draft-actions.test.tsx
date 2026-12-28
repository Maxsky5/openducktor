import { specPlanBuildPromptKey } from "@openducktor/workflows/test-support";
import { describe, expect, mock, test } from "bun:test";
import type { SettingsSnapshot } from "@openducktor/contracts";
import { useState } from "react";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { useSettingsModalDirtyDraftActions } from "./use-settings-modal-dirty-draft-actions";
import { useSettingsModalDraftActions } from "./use-settings-modal-draft-actions";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = {
  selectedWorkspaceId: string | null;
  initialSnapshot: SettingsSnapshot;
};

const createSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    workspaces: {
      repo: {
        workspaceId: "repo",
        workspaceName: "Repo",
        environment: {},
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
        branchPrefix: "odt",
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

const useDirtyDraftActionsHarness = ({ selectedWorkspaceId, initialSnapshot }: HookArgs) => {
  const [snapshotDraft, setSnapshotDraft] = useState<SettingsSnapshot | null>(initialSnapshot);
  const [clearSaveError] = useState(() => mock(() => {}));
  const draftActions = useSettingsModalDraftActions({
    selectedWorkspaceId,
    setSnapshotDraft,
  });
  const actions = useSettingsModalDirtyDraftActions({
    clearSaveError,
    draftActions,
  });

  return {
    snapshotDraft,
    clearSaveError,
    ...actions,
  };
};

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useDirtyDraftActionsHarness, initialProps);

describe("useSettingsModalDirtyDraftActions", () => {
  test("keeps action references stable after a draft edit", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: null,
      initialSnapshot: createSnapshot(),
    });
    await harness.mount();
    const { updateGlobalSystemSettings, updateSelectedRepoAgentDefault } = harness.getLatest();
    await harness.run((state) =>
      state.updateGlobalSystemSettings(() => ({ preferredOpenInToolId: "zed" })),
    );
    expect(harness.getLatest().snapshotDraft?.system).toEqual({ preferredOpenInToolId: "zed" });
    expect(harness.getLatest().updateGlobalSystemSettings).toBe(updateGlobalSystemSettings);
    expect(harness.getLatest().updateSelectedRepoAgentDefault).toBe(updateSelectedRepoAgentDefault);
    await harness.unmount();
  });

  test("clears the save error once before dispatching a draft update", async () => {
    const calls: string[] = [];
    const setSnapshotDraft = () => calls.push("update draft");
    const clearSaveError = () => calls.push("clear error");
    const harness = createSharedHookHarness(() => {
      const draftActions = useSettingsModalDraftActions({
        selectedWorkspaceId: "repo",
        setSnapshotDraft,
      });
      return useSettingsModalDirtyDraftActions({ clearSaveError, draftActions });
    }, undefined);

    await harness.mount();
    await harness.run((actions) => actions.clearSelectedRepoDefaultModel());
    expect(calls).toEqual(["clear error", "update draft"]);
    await harness.unmount();
  });

  test("clears save errors for each draft edit", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo",
      initialSnapshot: createSnapshot(),
    });

    await harness.mount();

    await harness.run((state) => {
      state.updateGlobalChatSettings((chat) => ({
        ...chat,
        showThinkingMessages: true,
      }));
      state.updateGlobalGeneralSettings((general) => ({
        ...general,
        openAgentStudioTabOnBackgroundSessionStart: false,
      }));
      state.updateGlobalAppearanceSettings((appearance) => ({
        ...appearance,
        horizontalScrollbarVisibility: "hide",
      }));
      state.updateGlobalAutopilotSettings((autopilot) => ({
        ...autopilot,
        alwaysStartQaReviewsFresh: true,
      }));
      state.updateSelectedRepoConfig((repoConfig) => ({
        ...repoConfig,
        branchPrefix: "feature/",
      }));
    });

    expect(harness.getLatest().clearSaveError).toHaveBeenCalledTimes(5);
    expect(harness.getLatest().snapshotDraft?.chat.showThinkingMessages).toBe(true);
    expect(
      harness.getLatest().snapshotDraft?.general.openAgentStudioTabOnBackgroundSessionStart,
    ).toBe(false);
    expect(harness.getLatest().snapshotDraft?.appearance.horizontalScrollbarVisibility).toBe(
      "hide",
    );
    expect(harness.getLatest().snapshotDraft?.autopilot.alwaysStartQaReviewsFresh).toBe(true);
    expect(harness.getLatest().snapshotDraft?.workspaces.repo?.branchPrefix).toBe("feature/");

    await harness.unmount();
  });

  test("routes repo prompt override and agent default edits through repo settings dirty tracking", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo",
      initialSnapshot: createSnapshot(),
    });

    await harness.mount();

    await harness.run((state) => {
      state.updateRepoPromptLayers((layers) => ({
        overrides: {
          ...layers.overrides,
          [specPlanBuildPromptKey("messages.spec_start")]: {
            template: "custom",
            baseVersion: 1,
            enabled: true,
          },
        },
        appends: {
          ...layers.appends,
          [specPlanBuildPromptKey("messages.spec_start")]: { text: "extra", enabled: true },
        },
      }));
      state.updateSelectedRepoAgentDefault("build", "profileId", "builder");
    });

    expect(
      harness.getLatest().snapshotDraft?.workspaces.repo?.promptOverrides[
        specPlanBuildPromptKey("messages.spec_start")
      ]?.template,
    ).toBe("custom");
    expect(
      harness.getLatest().snapshotDraft?.workspaces.repo?.promptAppends[
        specPlanBuildPromptKey("messages.spec_start")
      ],
    ).toEqual({ text: "extra", enabled: true });
    expect(harness.getLatest().snapshotDraft?.workspaces.repo?.agentDefaults.build?.profileId).toBe(
      "builder",
    );

    await harness.unmount();
  });
});
