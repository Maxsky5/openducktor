import { describe, expect, mock, test } from "bun:test";
import {
  type GitProviderRepository,
  type SettingsRepoConfig,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { useState } from "react";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { useSettingsModalRepositoryActions } from "./use-settings-modal-repository-actions";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = {
  selectedWorkspace: WorkspaceRef | null;
  initialRepoConfig: SettingsRepoConfig;
  detectGithubRepository: (workspace: WorkspaceRef) => Promise<GitProviderRepository | null>;
};

const createRepoConfig = (): SettingsRepoConfig => ({
  workspaceId: "repo-a",
  workspaceName: "Repo A",
  checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo-a" },
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
});

const useRepositoryActionsHarness = ({
  selectedWorkspace,
  initialRepoConfig,
  detectGithubRepository,
}: HookArgs) => {
  const [repoConfig, setRepoConfig] = useState(initialRepoConfig);
  const actions = useSettingsModalRepositoryActions({
    selectedWorkspace,
    detectGithubRepository,
    updateSelectedRepoConfig: (updater) => {
      setRepoConfig((current) => updater(current));
    },
  });

  return {
    repoConfig,
    ...actions,
  };
};

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useRepositoryActionsHarness, initialProps);

describe("useSettingsModalRepositoryActions", () => {
  test("no-ops when no repository is selected", async () => {
    const detectGithubRepository = mock(async () => ({
      host: "github.com",
      owner: "duck",
      name: "repo",
    }));
    const harness = createHookHarness({
      selectedWorkspace: null,
      initialRepoConfig: createRepoConfig(),
      detectGithubRepository,
    });

    await harness.mount();

    let detected: GitProviderRepository | null = null;
    await harness.run(async (state) => {
      detected = await state.detectSelectedRepoGithubRepository();
    });

    expect(detected).toBeNull();
    expect(detectGithubRepository).toHaveBeenCalledTimes(0);
    expect(harness.getLatest().repoConfig.git.provider).toBeUndefined();

    await harness.unmount();
  });

  test("updates the selected repo github config and preserves an existing enabled state", async () => {
    const detectGithubRepository = mock(async () => ({
      host: "github.com",
      owner: "duck",
      name: "repo",
    }));
    const initialRepoConfig: SettingsRepoConfig = {
      ...createRepoConfig(),
      git: {
        provider: {
          id: "github",
          enabled: false,
          autoDetected: false,
          repository: { host: "github.com", owner: "existing", name: "repo" },
        },
      },
    };
    const harness = createHookHarness({
      selectedWorkspace: { workspaceId: "repo-a" },
      initialRepoConfig,
      detectGithubRepository,
    });

    await harness.mount();

    const detectedRepositories = new Array<GitProviderRepository | null>();
    await harness.run(async (state) => {
      detectedRepositories.push(await state.detectSelectedRepoGithubRepository());
    });

    expect(detectGithubRepository).toHaveBeenCalledWith({ workspaceId: "repo-a" });
    const [detectedRepo] = detectedRepositories;
    expect(detectedRepo).not.toBeNull();
    if (!detectedRepo) {
      throw new Error("Expected detected repository");
    }
    if (!("host" in detectedRepo)) {
      throw new Error("Expected detected GitHub repository");
    }
    expect(detectedRepo.host).toBe("github.com");
    expect(detectedRepo.owner).toBe("duck");
    expect(detectedRepo.name).toBe("repo");
    const githubProvider = harness.getLatest().repoConfig.git.provider;
    if (!githubProvider) {
      throw new Error("Expected GitHub provider settings");
    }
    if (!githubProvider.repository || !("host" in githubProvider.repository)) {
      throw new Error("Expected GitHub repository settings");
    }
    expect(githubProvider.enabled).toBe(false);
    expect(githubProvider.autoDetected).toBe(true);
    expect(githubProvider.repository.host).toBe("github.com");
    expect(githubProvider.repository.owner).toBe("duck");
    expect(githubProvider.repository.name).toBe("repo");

    await harness.unmount();
  });

  test("does not replace a configured non-GitHub provider", async () => {
    const detectGithubRepository = mock(async () => ({
      host: "github.com",
      owner: "duck",
      name: "repo",
    }));
    const gitlabProvider = {
      id: "gitlab",
      enabled: true,
      autoDetected: false,
      repository: { host: "gitlab.com", owner: "duck", name: "repo" },
    } as const;
    const harness = createHookHarness({
      selectedWorkspace: { workspaceId: "repo-a" },
      initialRepoConfig: {
        ...createRepoConfig(),
        git: { provider: gitlabProvider },
      },
      detectGithubRepository,
    });

    await harness.mount();

    await harness.run(async (state) => {
      await state.detectSelectedRepoGithubRepository();
    });

    expect(harness.getLatest().repoConfig.git.provider).toEqual(gitlabProvider);

    await harness.unmount();
  });
});
