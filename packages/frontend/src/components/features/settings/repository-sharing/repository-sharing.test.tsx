import { modelDefaultsForReview } from "./repository-sharing-model";
import { findDefaultsUsingProfile } from "../settings-runtime-profiles-model";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  sharedSettingKey,
  type SharedRepoSettingsSaveInput,
  type SharedRepoSettingsTrustInput,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  localConfig,
  openSharingMenu,
  renderHarness,
  scope,
  settingsReview,
} from "./repository-sharing-test-harness";

const claudeCatalog: AgentModelCatalog = {
  runtime: CLAUDE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "claude-opus-5-5",
      providerId: "claude",
      providerName: "Claude",
      modelId: "claude-opus-5-5",
      modelName: "Opus 5.5",
      variants: ["high"],
    },
  ],
  defaultModelsByProvider: { claude: "claude-opus-5-5" },
};

test("the model warning uses the trusted default and respects local overrides and unsaved shared edits", () => {
  const model = {
    runtimeKind: "claude" as const,
    providerId: "claude",
    modelId: "claude-opus-5-5",
  };
  const shared = settingsReview({ version: 1, defaultModel: model });
  const local = localConfig();
  const affected = (snapshot: ReturnType<typeof modelDefaultsForReview>) =>
    findDefaultsUsingProfile(
      snapshot,
      [],
      "claude",
      [{ providerId: "claude", modelIds: [model.modelId] }],
      claudeCatalog,
    ).map((entry) => entry.scope);
  const review = [{ data: shared, error: null }];
  const noDraft = () => undefined;
  expect(affected(modelDefaultsForReview([local], review, noDraft))).toEqual(["Default model"]);
  expect(
    affected(
      modelDefaultsForReview([local], review, (workspaceId) =>
        workspaceId === "repo" ? { version: 1, namingModel: model } : undefined,
      ),
    ),
  ).toEqual(["Naming model"]);
  const override = localConfig({
    sharedSettingOverrides: [sharedSettingKey({ name: "defaultModel" })],
  });
  expect(affected(modelDefaultsForReview([override], review, noDraft))).toEqual([]);
  expect(
    affected(
      modelDefaultsForReview(
        [local],
        [{ data: { ...shared, trust: "untrusted" }, error: null }],
        noDraft,
      ),
    ),
  ).toEqual([]);
  expect(
    modelDefaultsForReview([local], [{ error: new Error("Offline"), data: undefined }], noDraft)
      .notice,
  ).toContain("Repo");
  expect(local.defaultModel).toBeUndefined();
});

const copyPathsField = () => screen.getByRole("textbox", { name: /Files copied to worktrees/ });

describe("repository sharing in Repository settings", () => {
  test("server script edits override the original checkout even without a shared file", async () => {
    const state = renderHarness({
      workspaceGetSharedRepoSettings: async () => settingsReview({ version: 1 }),
    });
    await screen.findByRole("button", { name: "Save Files copied to worktrees in repository" });
    fireEvent.change(copyPathsField(), { target: { value: "config.lock" } });
    const key = sharedSettingKey({ name: "worktreeCopyPaths" });
    expect(state.current.local.sharedSettingOverrides).toEqual([key]);
    fireEvent.change(copyPathsField(), { target: { value: "" } });
    expect(state.current.local.sharedSettingOverrides).toEqual([key]);
    expect(screen.getByText("No repository edits")).toBeTruthy();
    // The server value replaces no other value, so no line comes under the field.
    expect(screen.queryByRole("button", { name: "Use it" })).toBeNull();
  });

  test("a kept value that a server value replaced stays under the field, and Use it clears the server value", async () => {
    const key = sharedSettingKey({ name: "worktreeCopyPaths" });
    const state = renderHarness(
      {
        workspaceGetSharedRepoSettings: async () =>
          settingsReview(
            { version: 1 },
            {
              local: { worktreeCopyPaths: [".env.local"], beforeWorktreeRemoval: [] },
              sources: [{ name: "worktreeCopyPaths", source: "server" }],
            },
          ),
      },
      localConfig({ worktreeCopyPaths: ["config.lock"], sharedSettingOverrides: [key] }),
    );
    const useIt = await screen.findByRole<HTMLButtonElement>("button", { name: "Use it" });
    const line = useIt.closest("p");
    expect(line?.textContent).toBe("Local value: .env.local · Use it");
    expect(useIt.disabled).toBe(false);

    fireEvent.click(useIt);
    expect(state.current.local.worktreeCopyPaths).toEqual([]);
    expect(state.current.local.sharedSettingOverrides).toBeUndefined();
    expect(useIt.closest("p")).toBe(line);
    expect(useIt.disabled).toBe(true);
  });

  test("an edit under a broken settings file keeps the cause of the block", async () => {
    const problem = {
      path: ".openducktor.json",
      message: "The file is not valid.",
      nextAction: "Fix .openducktor.json.",
    };
    renderHarness({
      workspaceGetSharedRepoSettings: async () =>
        settingsReview(
          { version: 1 },
          {
            settings: { state: "invalid", revision: "file-1", text: "{", problem },
            blocked: { names: ["worktreeCopyPaths"], problem },
          },
        ),
    });
    expect(await screen.findAllByText(problem.nextAction)).toHaveLength(2);
    fireEvent.change(copyPathsField(), { target: { value: "config.lock" } });
    expect(screen.getAllByText(problem.nextAction)).toHaveLength(2);
  });

  test("a server variable edit stays out of a trusted shared file", async () => {
    const state = renderHarness({
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, environment: { MODE: "shared" } }),
    });
    await screen.findByRole("button", { name: "Save Files copied to worktrees in repository" });
    act(() =>
      state.current.update((config) => ({
        ...config,
        environment: { ...config.environment, MODE: "server" },
      })),
    );
    expect(state.current.local.environment).toEqual({ MODE: "server" });
    expect(screen.getByText("No repository edits")).toBeTruthy();
  });

  test("a setting in the repository shows its value, and its editor edits the repository value", async () => {
    const saves: SharedRepoSettingsSaveInput[] = [];
    const state = renderHarness({
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, worktreeCopyPaths: [".env"] }),
      workspaceSaveSharedRepoSettings: async (input) => {
        saves.push(input);
        return { path: "/repo/.openducktor.json", revision: "file-2" };
      },
    });
    expect(
      await screen.findByRole("button", { name: "Files copied to worktrees: In repository" }),
    ).toBeTruthy();
    expect(copyPathsField()).toHaveProperty("value", ".env");

    fireEvent.change(copyPathsField(), { target: { value: ".env\nREADME.md" } });
    expect(screen.getByText("Repository edits")).toBeTruthy();
    expect(state.current.local.worktreeCopyPaths).toEqual([]);
    expect(state.current.local.sharedSettingOverrides).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      scope,
      runnerId: TEST_RUNNER_ID,
      expectedRevision: "file-1",
      file: { version: 1, worktreeCopyPaths: [".env", "README.md"] },
    });
  });

  test("Save in repository copies the local value into the shared file", async () => {
    const saves: SharedRepoSettingsSaveInput[] = [];
    renderHarness(
      {
        workspaceGetSharedRepoSettings: async () => settingsReview({ version: 1 }),
        workspaceSaveSharedRepoSettings: async (input) => {
          saves.push(input);
          return { path: "/repo/.openducktor.json", revision: "file-2" };
        },
      },
      localConfig({ hooks: { beforeWorktreeRemoval: ["make clean"] } }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Save Before worktree removal script in repository",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Before worktree removal script: In repository" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]?.file).toEqual({ version: 1, beforeWorktreeRemoval: ["make clean"] });
  });

  test("a local value edits the local value and shows the repository value under the field", async () => {
    const key = sharedSettingKey({ name: "worktreeCopyPaths" });
    const state = renderHarness(
      {
        workspaceGetSharedRepoSettings: async () =>
          settingsReview({ version: 1, worktreeCopyPaths: [".env"] }),
      },
      localConfig({ worktreeCopyPaths: ["mine"], sharedSettingOverrides: [key] }),
    );
    expect(await screen.findByText(".env")).toBeTruthy();
    expect(copyPathsField()).toHaveProperty("value", "mine");
    fireEvent.change(copyPathsField(), { target: { value: "other" } });
    expect(state.current.local.worktreeCopyPaths).toEqual(["other"]);
    expect(screen.getByText("No repository edits")).toBeTruthy();

    const menu = await openSharingMenu(/Files copied to worktrees: Server value/);
    expect(within(menu).getByRole("menuitem", { name: "Remove from repository" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Use the repository value" }));
    await waitFor(() => expect(state.current.local.sharedSettingOverrides).toBeUndefined());
    expect(copyPathsField()).toHaveProperty("value", ".env");
    expect(state.current.local.worktreeCopyPaths).toEqual([]);
  });

  test("Use it under the field of a local value uses the repository value", async () => {
    const key = sharedSettingKey({ name: "worktreeCopyPaths" });
    const state = renderHarness(
      {
        workspaceGetSharedRepoSettings: async () =>
          settingsReview({ version: 1, worktreeCopyPaths: [".env"] }),
      },
      localConfig({ worktreeCopyPaths: ["mine"], sharedSettingOverrides: [key] }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Use it" }));
    await waitFor(() => expect(state.current.local.sharedSettingOverrides).toBeUndefined());
  });

  test("a save moves the edits onto a file that a teammate changed", async () => {
    const saves: SharedRepoSettingsSaveInput[] = [];
    let latest = settingsReview({ version: 1, worktreeCopyPaths: [".env"] });
    renderHarness({
      workspaceGetSharedRepoSettings: async () => latest,
      workspaceSaveSharedRepoSettings: async (input) => {
        saves.push(input);
        if (input.expectedRevision === "file-1") throw new Error("The file changed.");
        return { path: "/repo/.openducktor.json", revision: "file-3" };
      },
    });
    await screen.findByRole("button", { name: /: In repository$/ });
    fireEvent.change(copyPathsField(), { target: { value: ".env\nREADME.md" } });
    latest = settingsReview(
      { version: 1, branchPrefix: "team", worktreeCopyPaths: [".env"] },
      {
        settings: {
          state: "valid",
          revision: "file-2",
          values: { version: 1, branchPrefix: "team", worktreeCopyPaths: [".env"] },
        },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toEqual({
      scope,
      runnerId: TEST_RUNNER_ID,
      expectedRevision: "file-2",
      file: { version: 1, branchPrefix: "team", worktreeCopyPaths: [".env", "README.md"] },
    });
  });

  test("a save stops and names the settings that both sides changed", async () => {
    const saves: SharedRepoSettingsSaveInput[] = [];
    let latest = settingsReview({ version: 1, worktreeCopyPaths: [".env"] });
    const state = renderHarness({
      workspaceGetSharedRepoSettings: async () => latest,
      workspaceSaveSharedRepoSettings: async (input) => {
        saves.push(input);
        throw new Error("The file changed.");
      },
    });
    await screen.findByRole("button", { name: /: In repository$/ });
    fireEvent.change(copyPathsField(), { target: { value: "mine" } });
    const theirs = { version: 1 as const, worktreeCopyPaths: ["theirs"] };
    latest = settingsReview(theirs, {
      settings: { state: "valid", revision: "file-2", values: theirs },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
    await waitFor(() => expect(state.current.saveError).toContain("Files copied to worktrees"));
    expect(saves).toHaveLength(1);
    expect(screen.getByText("Repository edits")).toBeTruthy();
  });

  test("an untrusted checkout asks for a review, and the trust names the reviewed files", async () => {
    const decisions: SharedRepoSettingsTrustInput[] = [];
    renderHarness({
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, worktreeCopyPaths: [".env"] }, { trust: "untrusted" }),
      workspaceSetSharedRepoSettingsTrust: async (input) => {
        decisions.push(input);
        return settingsReview({ version: 1, worktreeCopyPaths: [".env"] });
      },
    });
    expect(await screen.findByText("Shared settings and workflows are off")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Files copied to worktrees: In repository, not trusted" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Repository value: \.env\. Trust the repository to use it\./),
    ).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Review and trust" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Trust Repo?" });
    const settings = within(dialog).getByRole("region", { name: "Settings" });
    expect(within(settings).getByText("Files copied to worktrees")).toBeTruthy();
    expect(within(settings).getByText(".env")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Trust repository" }));
    await waitFor(() => expect(decisions).toHaveLength(1));
    expect(decisions[0]).toEqual({
      ...scope,
      runnerId: TEST_RUNNER_ID,
      expectedRepoPath: "/repo",
      decision: { kind: "trust", reviewRevision: "review-1", commandsDigest: "commands-1" },
    });
  });

  test("the trust review names models and roles as the other settings do", async () => {
    const opus = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "claude-opus-5-5",
    };
    const values = {
      version: 1 as const,
      defaultModel: { ...opus, variant: "high" },
      agentDefaults: { build: opus },
    };
    renderHarness(
      {
        workspaceGetSharedRepoSettings: async () => settingsReview(values, { trust: "untrusted" }),
      },
      localConfig(),
      { catalog: claudeCatalog },
    );
    fireEvent.click((await screen.findAllByRole("button", { name: "Review and trust" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Trust Repo?" });
    const settings = within(dialog).getByRole("region", { name: "Settings" });
    expect(within(settings).getByText("Claude · Opus 5.5 · high")).toBeTruthy();
    expect(within(settings).getByText("Model default · Builder")).toBeTruthy();
    expect(within(settings).getByText("Claude · Opus 5.5")).toBeTruthy();
  });

  test("changed commands ask for a review of the commands only", async () => {
    const decisions: SharedRepoSettingsTrustInput[] = [];
    const review = settingsReview(
      { version: 1 },
      {
        trust: "commands_changed",
        commands: {
          digest: "commands-2",
          items: [
            {
              setting: "actions",
              id: "install",
              name: "Install",
              command: "bun install",
              runOnWorktreeCreate: true,
            },
          ],
        },
      },
    );
    renderHarness({
      workspaceGetSharedRepoSettings: async () => review,
      workspaceSetSharedRepoSettingsTrust: async (input) => {
        decisions.push(input);
        return settingsReview({ version: 1 });
      },
    });
    expect(await screen.findByText("The repository commands changed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review commands" }));
    const dialog = await screen.findByRole("dialog", { name: "Trust the new commands of Repo?" });
    const commands = within(dialog).getByRole("region", { name: "Commands" });
    expect(within(commands).getByText("Install")).toBeTruthy();
    expect(within(commands).getByText("Runs on worktree creation")).toBeTruthy();
    expect(within(commands).getByText("bun install")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Trust commands" }));
    await waitFor(() => expect(decisions).toHaveLength(1));
    expect(decisions[0]?.decision).toEqual({
      kind: "trust",
      reviewRevision: "review-1",
      commandsDigest: "commands-2",
    });
  });

  test("a trusted repository says so, and Revoke trust revokes it", async () => {
    const decisions: SharedRepoSettingsTrustInput[] = [];
    renderHarness({
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, worktreeCopyPaths: [".env"] }),
      workspaceSetSharedRepoSettingsTrust: async (input) => {
        decisions.push(input);
        return settingsReview({ version: 1, worktreeCopyPaths: [".env"] }, { trust: "untrusted" });
      },
    });
    expect(await screen.findByText("Trusted repository")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke trust" }));
    await waitFor(() =>
      expect(decisions).toEqual([
        {
          ...scope,
          runnerId: TEST_RUNNER_ID,
          expectedRepoPath: "/repo",
          decision: { kind: "revoke" },
        },
      ]),
    );
  });

  test("a host without shared files shows no sharing", async () => {
    renderHarness(
      { workspaceGetSharedRepoSettings: async () => settingsReview({ version: 1 }) },
      localConfig(),
      { capability: false },
    );
    expect(await screen.findByText("No repository edits")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /in repository/i })).toBeNull();
  });
});
