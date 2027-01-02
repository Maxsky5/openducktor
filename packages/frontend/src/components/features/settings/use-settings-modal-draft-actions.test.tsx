import { specPlanBuildPromptKey, rolePromptKey } from "@openducktor/workflows/test-support";
import { describe, expect, test } from "bun:test";
import type { SettingsSnapshot } from "@openducktor/contracts";
import { useState } from "react";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createSettingsSnapshotFixture,
  createRepoSettingsConfigFixture,
} from "@/test-utils/shared-test-fixtures";
import { useSettingsModalDraftActions } from "./use-settings-modal-draft-actions";

type HarnessArgs = {
  selectedWorkspaceId: string | null;
  initialSnapshot: SettingsSnapshot;
};

const createInitialSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    workspaces: {
      "repo-a": {
        ...createRepoSettingsConfigFixture("repo-a", "/repo-a"),
        branchPrefix: "obp",
        defaultModel: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "",
          profileId: "",
        },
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
        appends: {
          ...layers.appends,
          [specPlanBuildPromptKey("messages.spec_start")]: { text: "extra", enabled: true },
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
    expect(
      snapshot?.workspaces["repo-a"]?.promptAppends[specPlanBuildPromptKey("messages.spec_start")],
    ).toEqual({ text: "extra", enabled: true });
    expect(snapshot?.globalPromptAppends[rolePromptKey("spec")]).toEqual({
      text: "more",
      enabled: true,
    });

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

  test("sets and clears the models of the selected repository", async () => {
    const harness = createHookHarness({
      selectedWorkspaceId: "repo-a",
      initialSnapshot: createInitialSnapshot(),
    });
    await harness.mount();
    const repository = () => harness.getLatest().snapshotDraft?.workspaces["repo-a"];
    const model = {
      runtimeKind: "codex" as const,
      providerId: "openai",
      modelId: "o3",
      variant: "high",
      profileId: "builder",
      speed: "fast",
    };

    await harness.run((state) => {
      state.updateSelectedRepoModel({ kind: "default" }, model);
      state.updateSelectedRepoModel({ kind: "naming" }, model);
      state.updateSelectedRepoModel({ kind: "role", roleId: "build" }, model);
    });
    expect(repository()?.defaultModel).toEqual(model);
    expect(repository()?.agentDefaults.build).toEqual(model);
    // A naming model has no agent and no speed.
    expect(repository()?.namingModel).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "o3",
      variant: "high",
    });

    await harness.run((state) => {
      state.updateSelectedRepoModel({ kind: "default" }, null);
      state.updateSelectedRepoModel({ kind: "naming" }, null);
      state.updateSelectedRepoModel({ kind: "role", roleId: "build" }, null);
    });
    expect(repository()?.defaultModel).toBeUndefined();
    expect(repository()?.namingModel).toBeUndefined();
    expect(repository()?.agentDefaults).not.toHaveProperty("build");
    await harness.unmount();
  });
});
