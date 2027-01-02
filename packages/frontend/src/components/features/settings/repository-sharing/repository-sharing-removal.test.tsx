import { describe, expect, test } from "bun:test";
import {
  promptOverrideKey,
  sharedSettingConfigValue,
  type SettingsRepoConfig,
  type SharedRepoSettingsFile,
  type SharedRepoSettingsSaveInput,
  type SharedSettingTarget,
} from "@openducktor/contracts";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { localConfig, renderHarness } from "./repository-sharing-test-harness";
import { settingsReview } from "@openducktor/frontend-core/test-support/settings-review-fixture";

const key = promptOverrideKey({ ownerKind: "role", ownerId: "spec", promptId: "instructions" });
const model = (modelId: string) => ({
  runtimeKind: "claude" as const,
  providerId: "claude",
  modelId,
});

/**
 * A setting of each kind that an editor can remove: the file value, a hidden local value, and the
 * edit that removes the value.
 */
const removable: {
  readonly name: string;
  readonly file: SharedRepoSettingsFile;
  readonly local: Partial<SettingsRepoConfig>;
  readonly remove: (config: SettingsRepoConfig) => SettingsRepoConfig;
  readonly target: SharedSettingTarget;
}[] = [
  {
    name: "a prompt append",
    file: { version: 1, promptAppends: { role: { spec: { instructions: { text: "Team" } } } } },
    local: { promptAppends: { [key]: { text: "Mine", enabled: true } } },
    remove: ({ promptAppends: { [key]: _removed, ...rest }, ...config }) => ({
      ...config,
      promptAppends: rest,
    }),
    target: { name: "promptAppends", entry: key },
  },
  {
    name: "a replacement prompt",
    file: {
      version: 1,
      promptOverrides: { role: { spec: { instructions: { template: "Team", baseVersion: 1 } } } },
    },
    local: { promptOverrides: { [key]: { template: "Mine", baseVersion: 1, enabled: true } } },
    remove: ({ promptOverrides: { [key]: _removed, ...rest }, ...config }) => ({
      ...config,
      promptOverrides: rest,
    }),
    target: { name: "promptOverrides", entry: key },
  },
  {
    name: "the default model",
    file: { version: 1, defaultModel: model("team") },
    local: { defaultModel: model("mine") },
    remove: (config) => ({ ...config, defaultModel: undefined }),
    target: { name: "defaultModel" },
  },
  {
    name: "the model of a role",
    file: { version: 1, agentDefaults: { build: model("team") } },
    local: { agentDefaults: { build: model("mine") } },
    remove: ({ agentDefaults: { build: _removed, ...rest }, ...config }) => ({
      ...config,
      agentDefaults: rest,
    }),
    target: { name: "agentDefaults", entry: "build" },
  },
];

describe("a removed repository value", () => {
  for (const setting of removable)
    test(`leaves the repository and the local settings: ${setting.name}`, async () => {
      const saves: SharedRepoSettingsSaveInput[] = [];
      const state = renderHarness(
        {
          // The copy paths show In repository once the review loads.
          workspaceGetSharedRepoSettings: async () =>
            settingsReview({ ...setting.file, worktreeCopyPaths: [".env"] }),
          workspaceSaveSharedRepoSettings: async (input) => {
            saves.push(input);
            return { path: "/repo/.openducktor.json", revision: "file-2" };
          },
        },
        localConfig(setting.local),
      );
      await screen.findByRole("button", { name: "Files copied to worktrees: In repository" });
      act(() => state.current.update(setting.remove));
      expect(sharedSettingConfigValue(state.current.local, setting.target)).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
      await waitFor(() => expect(saves).toHaveLength(1));
      expect(saves[0]?.file).toEqual({ version: 1, worktreeCopyPaths: [".env"] });
    });

  test("an edit that keeps the value keeps the hidden local value", async () => {
    const [append] = removable;
    const state = renderHarness(
      {
        workspaceGetSharedRepoSettings: async () =>
          settingsReview({ ...append!.file, worktreeCopyPaths: [".env"] }),
      },
      localConfig(append!.local),
    );
    await screen.findByRole("button", { name: "Files copied to worktrees: In repository" });
    act(() =>
      state.current.update((config) => ({
        ...config,
        promptAppends: { [key]: { text: "Team edit", enabled: true } },
      })),
    );
    expect(state.current.local.promptAppends[key]).toEqual({ text: "Mine", enabled: true });
  });
});
