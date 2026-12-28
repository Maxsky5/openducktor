import type { HostClient } from "@openducktor/host-client";
import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  GITHUB_PROVIDER_DESCRIPTOR,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  effectiveRepoConfigSchema,
  type GitProviderConfig,
  type GlobalGitConfig,
  type GitProviderHealth,
  type SettingsRepoConfig,
} from "@openducktor/contracts";
import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act, createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryObserver } from "@tanstack/react-query";
import { repositoryGitProviderContextQueryOptions } from "@openducktor/frontend-core/queries/git-provider-context";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { SettingsGitSection } from "./settings-git-section";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { RepositoryGitSection } from "./settings-repository-git-section";
import type { GitProviderState } from "./use-repository-git-section-model";

const authenticatedGitProviderHealth: GitProviderHealth = {
  providerId: "github",
  enabled: true,
  available: true,
  executablePath: "gh",
  version: "gh version 2.73.0",
  authenticated: true,
  account: "octocat",
  repositoryMappingValid: true,
};

const loadedState = (health: GitProviderHealth): GitProviderState => ({
  status: "loaded",
  context: {
    descriptor: GITHUB_PROVIDER_DESCRIPTOR,
    config: {
      id: GITHUB_PROVIDER_DESCRIPTOR.id,
      enabled: health.enabled,
      autoDetected: false,
    },
    health,
  },
});

const REPO_CHECKOUT = testWorkspaceCheckout("/repo", "repo");

const baseRepoConfig: SettingsRepoConfig = {
  workspaceId: "repo",
  workspaceName: "Repo",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {
    provider: {
      id: "github",
      enabled: true,
      autoDetected: true,
      repository: {
        host: "github.com",
        owner: "openai",
        name: "openducktor",
      },
    },
  },
  hooks: {
    beforeWorktreeRemoval: [],
  },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
};

const createGiteaProvider = (): GitProviderConfig => ({
  id: "gitea",
  enabled: true,
  autoDetected: false,
  repository: { host: "gitea.com", owner: "acme", name: "widget" },
});

describe("settings git sections", () => {
  const renderGitSection = (
    git: GlobalGitConfig,
    onUpdateGit: (updater: (current: GlobalGitConfig) => GlobalGitConfig) => void,
    { pullRequestsSupported = true }: { pullRequestsSupported?: boolean } = {},
  ) =>
    render(
      createElement(
        QueryProvider,
        {
          connection: createTestClientConnection({
            host: createTestHostConnection({
              hasCapability: (capability) =>
                pullRequestsSupported || capability !== REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
            }),
          }),
        },
        createElement(SettingsGitSection, { git, disabled: false, onUpdateGit }),
      ),
    );
  const defaultGit: GlobalGitConfig = {
    defaultMergeMethod: "merge_commit",
    removeWorktreeOnClose: true,
    sessionPullRequestMergeAction: "keep",
  };

  test("renders global Git defaults without provider details", () => {
    const view = renderGitSection(defaultGit, () => {});
    try {
      expect(screen.getByText("Default merge method")).toBeTruthy();
      expect(screen.queryByText("GitHub CLI")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("turns off the worktree removal on close", () => {
    let git = defaultGit;
    const view = renderGitSection(git, (updater) => {
      git = updater(git);
    });

    try {
      fireEvent.click(screen.getByRole("switch", { name: "Remove task worktree on close" }));
      expect(git.removeWorktreeOnClose).toBe(false);
    } finally {
      view.unmount();
    }
  });

  test("shows the session pull request merge choice only on a host that has it", () => {
    const supported = renderGitSection(defaultGit, () => {});
    try {
      expect(screen.getByText("When a session pull request merges")).toBeTruthy();
      expect(screen.getByText("Keep session")).toBeTruthy();
    } finally {
      supported.unmount();
    }
    const older = renderGitSection(defaultGit, () => {}, { pullRequestsSupported: false });
    try {
      expect(screen.queryByText("When a session pull request merges")).toBeNull();
    } finally {
      older.unmount();
    }
  });

  test("renders repository readiness blockers when GitHub auth is missing", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: baseRepoConfig,
        providerState: loadedState({
          ...authenticatedGitProviderHealth,
          available: false,
          authenticated: false,
          account: null,
          reason: "Run `gh auth login` to connect GitHub.",
        }),
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain(">GitHub<");
    expect(html).toContain("Not ready");
    expect(html).toMatch(/Run <code [^>]*>gh auth login<\/code> to connect GitHub\./);
    expect(html).toContain("openai/openducktor");
  });

  test("renders the configured provider label and description from its descriptor", () => {
    const giteaProvider = createGiteaProvider();
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: {
          ...baseRepoConfig,
          git: { provider: giteaProvider },
        },
        providerState: {
          status: "loaded",
          context: {
            descriptor: {
              id: "gitea",
              label: "Gitea",
              description: "Gitea repository hosting.",
              capabilities: {
                supportsPullRequests: true,
                supportsPullRequestReview: false,
              },
            },
            config: giteaProvider,
            health: {
              providerId: "gitea",
              enabled: true,
              available: true,
              executablePath: "glab",
              version: "1.0.0",
              authenticated: true,
              account: "tester",
              repositoryMappingValid: true,
            },
          },
        },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain(">Gitea<");
    expect(html).not.toContain("Gitea Pull Requests");
    expect(html).toContain("Gitea repository hosting.");
  });

  test("does not use GitHub copy when a configured provider read fails", () => {
    const giteaProvider = createGiteaProvider();
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: {
          ...baseRepoConfig,
          git: { provider: giteaProvider },
        },
        providerState: {
          status: "error",
          message: "Could not load Gitea health.",
        },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain(">Git provider gitea<");
    expect(html).toContain("This repository uses gitea.");
    expect(html).not.toContain("GitHub repository hosting and Pull Request integration.");
  });

  test("does not report a missing CLI while GitHub is disabled", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: {
          ...baseRepoConfig,
          git: {
            provider: {
              ...baseRepoConfig.git.provider!,
              enabled: false,
            },
          },
        },
        providerState: { status: "idle" },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain("Pull requests disabled");
    expect(html).not.toContain("CLI missing");
  });

  test("shows a pending GitHub health check without reporting a missing CLI", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: baseRepoConfig,
        providerState: { status: "pending" },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain("Checking CLI");
    expect(html).not.toContain("CLI missing");
  });

  test("shows a failed GitHub health check without reporting a missing CLI", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: baseRepoConfig,
        providerState: { status: "error", message: "Health command failed." },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain("Health check failed");
    expect(html).toContain("Health command failed.");
    expect(html).not.toContain("CLI missing");
  });

  test("does not use saved health for an unsaved GitHub provider", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: baseRepoConfig,
        providerState: { status: "draft" },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain("Not ready");
    expect(html).toContain("Save settings to check GitHub health.");
    expect(html).not.toContain("GitHub pull requests are ready");
    expect(html).not.toContain("CLI installed");
  });

  test("renders enterprise host repository readiness without assuming github.com auth", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: {
          ...baseRepoConfig,
          git: {
            provider: {
              id: "github",
              enabled: true,
              autoDetected: false,
              repository: {
                host: "github.mycorp.com",
                owner: "openai",
                name: "openducktor",
              },
            },
          },
        },
        providerState: loadedState(authenticatedGitProviderHealth),
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: () => baseRepoConfig,
      }),
    );

    expect(html).toContain("Configured");
    expect(html).toContain("github.mycorp.com");
    expect(html).toContain("GitHub pull requests are ready");
  });

  test("allows editing repository inputs without crashing when the field is temporarily blank", () => {
    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState<SettingsRepoConfig>({
        ...baseRepoConfig,
        git: {
          provider: {
            id: "github",
            enabled: true,
            autoDetected: false,
            repository: {
              host: "github.com",
              owner: "openai",
              name: "openducktor",
            },
          },
        },
      });

      return createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: loadedState(authenticatedGitProviderHealth),
        disabled: false,
        onDetectGithubRepository: async () => null,
        onUpdateSelectedRepoConfig: (updater) => {
          setRepoConfig(updater);
        },
      });
    };

    const rendered = render(createElement(ControlledRepositoryGitSection));

    try {
      fireEvent.click(screen.getByRole("button", { name: /edit manually/i }));

      const repoInput = rendered.container.querySelector("#repo-github-name");
      if (!(repoInput instanceof HTMLInputElement)) {
        throw new Error("Expected repo name input");
      }

      fireEvent.change(repoInput, { target: { value: "" } });
      fireEvent.change(repoInput, { target: { value: "fairnest-renamed" } });

      expect(screen.getByRole("button", { name: /hide manual edit/i })).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("detecting from origin updates the repository draft that gets saved", async () => {
    let repoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "github",
          enabled: true,
          autoDetected: false,
          repository: {
            host: "github.com",
            owner: "before-click",
            name: "before-click",
          },
        },
      },
    };

    const onDetectGithubRepository = mock(async () => ({
      host: "github.com",
      owner: "acme",
      name: "widget",
    }));

    const onUpdateSelectedRepoConfig = (
      updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
    ): SettingsRepoConfig => {
      repoConfig = updater(repoConfig);
      return repoConfig;
    };

    const rendered = render(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: loadedState(authenticatedGitProviderHealth),
        disabled: false,
        onDetectGithubRepository,
        onUpdateSelectedRepoConfig,
      }),
    );

    try {
      expect(repoConfig.git.provider?.repository).toEqual({
        host: "github.com",
        owner: "before-click",
        name: "before-click",
      });
      expect(onDetectGithubRepository).toHaveBeenCalledTimes(0);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /detect from origin/i }));
      });

      expect(repoConfig.git.provider?.repository).toEqual({
        host: "github.com",
        owner: "acme",
        name: "widget",
      });
      expect(onDetectGithubRepository).toHaveBeenCalledTimes(1);
    } finally {
      rendered.unmount();
    }
  });

  test("allows removing another configured provider before configuring GitHub", async () => {
    const onDetectGithubRepository = mock(async () => null);
    const giteaProvider = createGiteaProvider();
    const initialRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: giteaProvider,
      },
    };
    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState(initialRepoConfig);
      return createElement(
        "div",
        null,
        createElement(
          "output",
          { "data-testid": "configured-provider-id" },
          repoConfig.git.provider?.id ?? "none",
        ),
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: loadedState(authenticatedGitProviderHealth),
          disabled: false,
          onDetectGithubRepository,
          onUpdateSelectedRepoConfig: setRepoConfig,
        }),
      );
    };
    const rendered = render(createElement(ControlledRepositoryGitSection));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(rendered.container.textContent).toContain(
        "Git provider gitea is configured. Remove it before you configure GitHub.",
      );
      expect(onDetectGithubRepository).toHaveBeenCalledTimes(0);
      expect(screen.queryByRole("switch")).toBeNull();
      expect(screen.queryByRole("button", { name: /detect from origin/i })).toBeNull();
      expect(rendered.container.querySelector("#repo-github-host")).toBeNull();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /remove provider/i }));
      });

      expect(screen.getByTestId("configured-provider-id").textContent).toBe("none");
      expect(screen.queryByRole("switch")).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: /GitHub/ }));
      expect(screen.getByTestId("configured-provider-id").textContent).toBe("github");
      expect(screen.getByRole("switch")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("does not replace a provider configured during origin detection", async () => {
    let repoConfig: SettingsRepoConfig = baseRepoConfig;
    const pendingDetection = Promise.withResolvers<{
      host: string;
      owner: string;
      name: string;
    } | null>();
    const onUpdateSelectedRepoConfig = (
      updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
    ): SettingsRepoConfig => {
      repoConfig = updater(repoConfig);
      return repoConfig;
    };
    const props = () => ({
      selectedCheckout: REPO_CHECKOUT,
      selectedRepoConfig: repoConfig,
      providerState: loadedState(authenticatedGitProviderHealth),
      disabled: false,
      onDetectGithubRepository: () => pendingDetection.promise,
      onUpdateSelectedRepoConfig,
    });
    const rendered = render(createElement(RepositoryGitSection, props()));

    try {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /detect from origin/i }));
        await Promise.resolve();
      });

      const giteaProvider = createGiteaProvider();
      repoConfig = {
        ...repoConfig,
        git: {
          provider: giteaProvider,
        },
      };
      rendered.rerender(createElement(RepositoryGitSection, props()));

      await act(async () => {
        pendingDetection.resolve({
          host: "github.com",
          owner: "detected",
          name: "repo",
        });
        await pendingDetection.promise;
        await Promise.resolve();
      });

      expect(repoConfig.git.provider).toBe(giteaProvider);
    } finally {
      rendered.unmount();
    }
  });

  test("same-repo manual edits invalidate an in-flight origin detection", async () => {
    let repoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "github",
          enabled: true,
          autoDetected: false,
          repository: undefined,
        },
      },
    };
    const pendingDetection = Promise.withResolvers<{
      host: string;
      owner: string;
      name: string;
    } | null>();

    const onUpdateSelectedRepoConfig = (
      updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
    ): SettingsRepoConfig => {
      repoConfig = updater(repoConfig);
      return repoConfig;
    };

    const rendered = render(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: loadedState(authenticatedGitProviderHealth),
        disabled: false,
        onDetectGithubRepository: () => pendingDetection.promise,
        onUpdateSelectedRepoConfig,
      }),
    );

    try {
      const ownerInput = rendered.container.querySelector("#repo-github-owner");
      const repoInput = rendered.container.querySelector("#repo-github-name");
      if (!(ownerInput instanceof HTMLInputElement) || !(repoInput instanceof HTMLInputElement)) {
        throw new Error("Expected repo owner and name inputs");
      }

      fireEvent.change(ownerInput, { target: { value: "manual-owner" } });
      fireEvent.change(repoInput, { target: { value: "manual-repo" } });

      await act(async () => {
        pendingDetection.resolve({
          host: "github.com",
          owner: "detected-owner",
          name: "detected-repo",
        });
        await pendingDetection.promise;
        await Promise.resolve();
      });

      expect(repoConfig.git.provider?.repository).toEqual({
        host: "github.com",
        owner: "manual-owner",
        name: "manual-repo",
      });
    } finally {
      rendered.unmount();
    }
  });

  test("keeps successful origin-detection feedback visible after coordinates are saved", async () => {
    const detectedMessage = "Detected acme/widget from origin. Save settings to keep this mapping.";
    const detection = Promise.withResolvers<{
      host: string;
      owner: string;
      name: string;
    }>();

    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState<SettingsRepoConfig>({
        ...baseRepoConfig,
        git: {
          provider: {
            id: "github",
            enabled: true,
            autoDetected: false,
            repository: undefined,
          },
        },
      });

      return createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: loadedState(authenticatedGitProviderHealth),
        disabled: false,
        onDetectGithubRepository: () => detection.promise,
        onUpdateSelectedRepoConfig: (updater) => {
          setRepoConfig(updater);
        },
      });
    };

    let rendered: ReturnType<typeof render> | undefined;
    await act(async () => {
      rendered = render(createElement(ControlledRepositoryGitSection));
      await Promise.resolve();
      await Promise.resolve();
    });

    try {
      await act(async () => {
        detection.resolve({
          host: "github.com",
          owner: "acme",
          name: "widget",
        });
        await detection.promise;
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(rendered?.container.textContent).toContain(detectedMessage);
      });
      const detectButton = screen.getByRole("button", {
        name: /detect from origin/i,
      });
      expect(detectButton).toBeInstanceOf(HTMLButtonElement);
      if (!(detectButton instanceof HTMLButtonElement)) throw new TypeError("Expected a button");
      expect(detectButton.disabled).toBe(false);
    } finally {
      rendered?.unmount();
    }
  });

  test("auto-detect waits for repo config before consuming the repo attempt", async () => {
    const detection = Promise.withResolvers<{
      host: string;
      owner: string;
      name: string;
    }>();
    const onDetectGithubRepository = mock(() => detection.promise);

    let rendered: ReturnType<typeof render> | undefined;
    await act(async () => {
      rendered = render(
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: null,
          providerState: loadedState(authenticatedGitProviderHealth),
          disabled: false,
          onDetectGithubRepository,
          onUpdateSelectedRepoConfig: () => baseRepoConfig,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    try {
      expect(rendered?.container.textContent).toBeTruthy();
      expect(onDetectGithubRepository).toHaveBeenCalledTimes(0);

      await act(async () => {
        rendered?.rerender(
          createElement(RepositoryGitSection, {
            selectedCheckout: REPO_CHECKOUT,
            selectedRepoConfig: {
              ...baseRepoConfig,
              git: {
                provider: {
                  id: "github",
                  enabled: true,
                  autoDetected: false,
                  repository: undefined,
                },
              },
            },
            providerState: loadedState(authenticatedGitProviderHealth),
            disabled: false,
            onDetectGithubRepository,
            onUpdateSelectedRepoConfig: () => baseRepoConfig,
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        detection.resolve({
          host: "github.com",
          owner: "acme",
          name: "widget",
        });
        await detection.promise;
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(onDetectGithubRepository).toHaveBeenCalledTimes(1);
      });
    } finally {
      rendered?.unmount();
    }
  });

  test("keeps the Git provider optional and does not probe GitHub when none is configured", async () => {
    const onDetectGithubRepository = mock(async () => null);
    const repoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {},
    };
    const rendered = render(
      createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: { status: "idle" },
        disabled: false,
        onDetectGithubRepository,
        onUpdateSelectedRepoConfig: () => repoConfig,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByRole("radiogroup", { name: "Git provider" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: /No provider/ }).getAttribute("aria-checked")).toBe(
        "true",
      );
      expect(rendered.container.textContent).not.toContain("GitHub Pull Requests");
      expect(rendered.container.textContent).not.toContain("Azure DevOps setup");
      expect(onDetectGithubRepository).toHaveBeenCalledTimes(0);
    } finally {
      rendered.unmount();
    }
  });

  const gitlabAccount = {
    accountId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11",
    instanceUrl: "https://gitlab.com",
    userId: 1,
    username: "alice",
    displayName: "Alice",
    authKind: "token" as const,
    tokenExpiresAt: null,
  };
  const newGitlabRepoConfig = (): SettingsRepoConfig => ({
    ...baseRepoConfig,
    git: { provider: { id: "gitlab", enabled: true, autoDetected: false } },
  });

  test("keeps a delayed GitLab account read away from a changed instance", async () => {
    let repoConfig = newGitlabRepoConfig();
    let resolveGitlabCom: (accounts: (typeof gitlabAccount)[]) => void = () => undefined;
    const listAccounts = mock(({ instanceUrl }: { instanceUrl: string }) =>
      instanceUrl === "https://gitlab.com"
        ? new Promise<(typeof gitlabAccount)[]>((resolve) => {
            resolveGitlabCom = resolve;
          })
        : Promise.resolve([]),
    );
    const connection = createTestClientConnection({ client: { gitlabAccountsList: listAccounts } });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: (updater) => {
            repoConfig = updater(repoConfig);
          },
        }),
      ),
    );

    try {
      fireEvent.change(screen.getByLabelText("Project path"), { target: { value: "group/app" } });
      await waitFor(() => expect(listAccounts).toHaveBeenCalled());
      fireEvent.change(screen.getByLabelText("Instance URL"), {
        target: { value: "https://code.corp" },
      });
      await act(async () => {
        resolveGitlabCom([gitlabAccount]);
        await Promise.resolve();
      });
      expect(repoConfig.git.provider?.repository).toMatchObject({
        instanceUrl: "https://code.corp",
      });
      expect(repoConfig.git.provider?.settings).toBeUndefined();
    } finally {
      rendered.unmount();
    }
  });

  const renderGitlabSection = (client: Partial<HostClient>) => {
    const state = { repoConfig: newGitlabRepoConfig() };
    const connection = createTestClientConnection({ client });
    const renderSection = () =>
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: state.repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: (updater) => {
            state.repoConfig = updater(state.repoConfig);
            rendered.rerender(renderSection());
          },
        }),
      );
    const rendered = render(renderSection());
    return { state, rendered };
  };

  test("keeps GitLab off when an account read ends after the user turned it off", async () => {
    let resolveAccounts: (accounts: (typeof gitlabAccount)[]) => void = () => undefined;
    const { state, rendered } = renderGitlabSection({
      gitlabAccountsList: mock(
        () =>
          new Promise<(typeof gitlabAccount)[]>((resolve) => {
            resolveAccounts = resolve;
          }),
      ),
    });

    try {
      fireEvent.change(screen.getByLabelText("Project path"), { target: { value: "group/app" } });
      fireEvent.click(screen.getByRole("switch", { name: "Enable GitLab provider" }));
      expect(state.repoConfig.git.provider?.enabled).toBe(false);
      await act(async () => {
        resolveAccounts([gitlabAccount]);
        await Promise.resolve();
      });
      expect(state.repoConfig.git.provider?.enabled).toBe(false);
    } finally {
      rendered.unmount();
    }
  });

  test("keeps a project edit made while Detect from origin runs", async () => {
    let finishDetect: () => void = () => undefined;
    const { state, rendered } = renderGitlabSection({
      gitlabAccountsList: async () => [],
      workspaceDetectGitlabRepository: () =>
        new Promise((resolve) => {
          finishDetect = () =>
            resolve({
              providerId: "gitlab",
              instanceUrl: "https://gitlab.com",
              projectPath: "group/from-origin",
            });
        }),
    });

    try {
      fireEvent.click(screen.getByRole("button", { name: "Detect from origin" }));
      fireEvent.change(screen.getByLabelText("Project path"), {
        target: { value: "group/manual" },
      });
      await act(async () => {
        finishDetect();
        await Promise.resolve();
      });
      expect(state.repoConfig.git.provider?.repository).toMatchObject({
        projectPath: "group/manual",
      });
    } finally {
      rendered.unmount();
    }
  });

  test("keeps No provider when a GitLab account read ends after the user removed GitLab", async () => {
    let repoConfig = newGitlabRepoConfig();
    let resolveAccounts: (accounts: (typeof gitlabAccount)[]) => void = () => undefined;
    const listAccounts = mock(
      () =>
        new Promise<(typeof gitlabAccount)[]>((resolve) => {
          resolveAccounts = resolve;
        }),
    );
    const connection = createTestClientConnection({ client: { gitlabAccountsList: listAccounts } });
    const renderSection = () =>
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: (updater) => {
            repoConfig = updater(repoConfig);
            rendered.rerender(renderSection());
          },
        }),
      );
    const rendered = render(renderSection());

    try {
      fireEvent.change(screen.getByLabelText("Project path"), { target: { value: "group/app" } });
      await waitFor(() => expect(listAccounts).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("radio", { name: "No provider" }));
      expect(repoConfig.git.provider).toBeUndefined();
      await act(async () => {
        resolveAccounts([gitlabAccount]);
        await Promise.resolve();
      });
      expect(repoConfig.git.provider).toBeUndefined();
    } finally {
      rendered.unmount();
    }
  });

  test("drops a GitLab sign-in startup that ends after the instance changed", async () => {
    let repoConfig = newGitlabRepoConfig();
    let finishStart: () => void = () => undefined;
    const startSignIn = mock(
      () =>
        new Promise<{
          attemptId: string;
          verificationUri: string;
          verificationUriComplete: string;
          userCode: string;
          expiresAt: string;
          nextPollAt: string;
        }>((resolve) => {
          finishStart = () =>
            resolve({
              attemptId: "9c7d6a52-55a2-4b8e-8f4a-4c1f0d8b2a10",
              verificationUri: "https://gitlab.com/oauth/device",
              verificationUriComplete: "https://gitlab.com/oauth/device?user_code=CODE",
              userCode: "CODE",
              expiresAt: "2099-01-01T00:00:00.000Z",
              nextPollAt: "2026-01-01T00:00:00.000Z",
            });
        }),
    );
    const pollSignIn = mock(async () => ({
      status: "pending" as const,
      nextPollAt: "2099-01-01T00:00:00.000Z",
    }));
    const connection = createTestClientConnection({
      client: {
        gitlabAccountsList: async () => [],
        gitlabSignInStart: startSignIn,
        gitlabSignInPoll: pollSignIn,
      },
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: (updater) => {
            repoConfig = updater(repoConfig);
          },
        }),
      ),
    );

    try {
      fireEvent.click(await screen.findByRole("button", { name: "Sign in with GitLab" }));
      await waitFor(() => expect(startSignIn).toHaveBeenCalledTimes(1));
      fireEvent.change(screen.getByLabelText("Instance URL"), {
        target: { value: "https://code.corp" },
      });
      await act(async () => {
        finishStart();
        await Promise.resolve();
      });
      expect(screen.queryByText("Waiting for your approval…")).toBeNull();
      expect(screen.queryByText("CODE")).toBeNull();
      expect(pollSignIn).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
    }
  });

  test("links the only saved GitLab account of the instance to a new repository", async () => {
    let repoConfig = newGitlabRepoConfig();
    const account = gitlabAccount;
    const listAccounts = mock(async () => [account]);
    const status = mock(async () => ({
      status: "ready" as const,
      account,
      projectId: 42,
      projectWebUrl: "https://gitlab.com/group/app",
    }));
    const connection = createTestClientConnection({
      client: { gitlabAccountsList: listAccounts, gitlabConnectionStatus: status },
    });
    const update = mock((updater: (current: SettingsRepoConfig) => SettingsRepoConfig) => {
      repoConfig = updater(repoConfig);
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: update,
        }),
      ),
    );

    try {
      fireEvent.change(screen.getByLabelText("Project path"), {
        target: { value: "group/sub/app" },
      });
      await waitFor(() =>
        expect(repoConfig.git.provider?.settings).toEqual({ accountId: account.accountId }),
      );
      expect(listAccounts).toHaveBeenCalledWith({ instanceUrl: "https://gitlab.com" });
      await waitFor(() =>
        expect(screen.getByText("Connected as @alice on gitlab.com")).toBeTruthy(),
      );
      expect(screen.getByRole("switch", { name: "Enable GitLab provider" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Use another account" })).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("does not read an Azure connection for unsaved provider settings", async () => {
    const repoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "services",
            serviceUrl: "https://dev.azure.com",
            organization: "OpenDucktor",
            project: "Desktop",
            name: "app",
          },
        },
      },
    };
    const getConnection = mock(async () => ({ status: "disconnected" as const }));
    const saveSettings = mock(async () => true);
    const connection = createTestClientConnection({
      client: { workspaceGetAzureDevOpsConnection: getConnection },
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onSaveSettings: saveSettings,
          onUpdateSelectedRepoConfig: () => repoConfig,
        }),
      ),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getConnection).toHaveBeenCalledTimes(0);
      expect(screen.getByRole("heading", { name: "1. Repository" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "2. Connection" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "3. Work item area" })).toBeTruthy();
      expect(screen.getByRole("switch", { name: "Enable Azure DevOps provider" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
      await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    } finally {
      rendered.unmount();
    }
  });

  test("keeps an old Azure connection out of a new unsaved repository", async () => {
    const savedConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "services",
            serviceUrl: "https://dev.azure.com",
            organization: "OpenDucktor",
            project: "Desktop",
            name: "old",
          },
        },
      },
    };
    const draftConfig: SettingsRepoConfig = {
      ...savedConfig,
      git: {
        provider: {
          ...savedConfig.git.provider!,
          repository: { ...savedConfig.git.provider!.repository!, name: "new" },
        },
      },
    };
    const getConnection = mock(async () => ({ status: "connected" as const, account: null }));
    const connection = createTestClientConnection({
      client: { workspaceGetAzureDevOpsConnection: getConnection },
    });
    const { queryClient } = connection;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture({ workspaces: { repo: savedConfig } }),
    );
    const rendered = render(
      <QueryProvider connection={connection}>
        <RepositoryGitSection
          selectedCheckout={REPO_CHECKOUT}
          selectedRepoConfig={draftConfig}
          providerState={{
            status: "loaded",
            context: {
              descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
              config: savedConfig.git.provider!,
              health: {
                providerId: "azure_devops",
                enabled: true,
                available: true,
                executablePath: null,
                version: null,
                authenticated: true,
                account: null,
                repositoryMappingValid: true,
              },
            },
          }}
          disabled={false}
          onDetectGithubRepository={async () => null}
          onSaveSettings={async () => true}
          onUpdateSelectedRepoConfig={() => draftConfig}
        />
      </QueryProvider>,
    );

    try {
      expect(screen.getByRole("button", { name: "Save and continue" })).toBeTruthy();
      expect(
        screen.getByText("Save the repository mapping in Connection before choosing an area."),
      ).toBeTruthy();
      expect(getConnection).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      queryClient.clear();
    }
  });

  test("keeps the connection while a changed area waits for the main settings save", async () => {
    const repository = {
      providerId: "azure_devops" as const,
      deployment: "services" as const,
      serviceUrl: "https://dev.azure.com",
      organization: "OpenDucktor",
      project: "Desktop",
      name: "app",
    };
    const savedConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository,
          settings: { areaPath: "desktop" },
        },
      },
    };
    const azureConnection = Promise.withResolvers<{ status: "connected"; account: null }>();
    const getConnection = mock(() => azureConnection.promise);
    const listAreas = mock(async () => ["Desktop", "Desktop\\Team"]);
    const connection = createTestClientConnection({
      client: {
        workspaceGetAzureDevOpsConnection: getConnection,
        workspaceGetRepoConfig: async () => effectiveRepoConfigSchema.parse(savedConfig),
        azureAreaPathsList: listAreas,
      },
    });
    const { queryClient } = connection;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture({ workspaces: { repo: savedConfig } }),
    );
    const saveSettings = mock(async () => true);

    const ControlledSection = ({ checkout }: { checkout: typeof REPO_CHECKOUT | null }) => {
      const [repoConfig, setRepoConfig] = useState(savedConfig);
      const areaPath = repoConfig.git.provider?.settings?.areaPath;
      const providerState: GitProviderState =
        areaPath === "desktop"
          ? {
              status: "loaded",
              context: {
                descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
                config: savedConfig.git.provider!,
                health: {
                  providerId: "azure_devops",
                  enabled: true,
                  available: true,
                  executablePath: null,
                  version: null,
                  authenticated: true,
                  account: null,
                  repositoryMappingValid: true,
                },
              },
            }
          : { status: "draft" };
      return (
        <RepositoryGitSection
          selectedCheckout={checkout}
          selectedRepoConfig={repoConfig}
          providerState={providerState}
          disabled={false}
          onDetectGithubRepository={async () => null}
          onUpdateSelectedRepoConfig={setRepoConfig}
          onSaveSettings={saveSettings}
        />
      );
    };
    const rendered = render(
      <QueryProvider connection={connection}>
        <ControlledSection checkout={REPO_CHECKOUT} />
      </QueryProvider>,
    );

    try {
      expect(listAreas).toHaveBeenCalledTimes(0);
      await act(async () => azureConnection.resolve({ status: "connected", account: null }));
      await waitFor(() => expect(listAreas).toHaveBeenCalledTimes(1));
      const selected = { workspaceId: "repo", targetRunnerId: REPO_CHECKOUT.runnerId };
      expect(getConnection).toHaveBeenCalledWith({ ...selected, repository });
      expect(listAreas).toHaveBeenCalledWith(selected);
      const areaPicker = screen.getByRole("button", { name: "Area path" });
      expect(areaPicker.hasAttribute("disabled")).toBe(false);
      expect(areaPicker.className).toContain("bg-card");
      expect(areaPicker.textContent).toContain("Desktop");
      fireEvent.click(areaPicker);
      fireEvent.click(screen.getByRole("option", { name: "Desktop\\Team" }));

      expect(screen.getByText("Connected with a personal access token.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save area path" })).toBeNull();
      expect(screen.queryByText("Save this area path to use it for work item imports.")).toBeNull();
      expect(saveSettings).not.toHaveBeenCalled();
      expect(getConnection).toHaveBeenCalledTimes(1);

      rendered.rerender(
        <QueryProvider connection={connection}>
          <ControlledSection checkout={null} />
        </QueryProvider>,
      );
      await waitFor(() => expect(listAreas).toHaveBeenLastCalledWith({ workspaceId: "repo" }));
      expect(getConnection).toHaveBeenLastCalledWith({ workspaceId: "repo", repository });
      expect(screen.getByText("Connected with a personal access token.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Disconnect" }).hasAttribute("disabled")).toBe(
        true,
      );
      expect(screen.getByLabelText("New personal access token").hasAttribute("disabled")).toBe(
        true,
      );
      expect(screen.getByRole("button", { name: "Detect remote" }).hasAttribute("disabled")).toBe(
        true,
      );
      expect(screen.getByRole("button", { name: "Enter manually" }).hasAttribute("disabled")).toBe(
        false,
      );
    } finally {
      rendered.unmount();
      queryClient.clear();
    }
  });

  test("shows explicit provider choices and defers Azure field errors until interaction", () => {
    const azureRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
        },
      },
    };
    const rendered = render(
      createElement(
        QueryProvider,
        null,
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: azureRepoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: () => azureRepoConfig,
        }),
      ),
    );

    try {
      expect(screen.getByRole("radiogroup", { name: "Git provider" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: /GitHub/ })).toBeTruthy();
      const azureChoice = screen.getByRole("radio", { name: "Azure DevOps" });
      expect(azureChoice.getAttribute("aria-checked")).toBe("true");
      expect(rendered.container.textContent).not.toContain("Use Azure Repos for pull requests");
      expect(rendered.container.textContent).toContain("/repo");
      expect(rendered.container.textContent).not.toContain(
        "Too small: expected string to have >=1 characters",
      );

      fireEvent.click(screen.getByRole("button", { name: "Enter manually" }));
      const organizationInput = screen.getByLabelText("Organization");
      fireEvent.blur(organizationInput);
      expect(rendered.container.textContent).toContain("Organization is required.");

      fireEvent.click(screen.getByRole("radio", { name: /Azure DevOps Server/ }));
      expect(screen.getByLabelText("Server address").getAttribute("placeholder")).toBe(
        "https://azure.example.com",
      );
      expect(rendered.container.textContent).toContain(
        "Include the full path if your server uses one.",
      );
    } finally {
      rendered.unmount();
    }
  });

  test("keeps invalid Azure edits and saves an explicit remote mapping draft", async () => {
    const onGitProviderValidationChange = mock((_errorCount: number) => {});
    const initialRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: false,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "server",
            serviceUrl: "https://azure.example.test/installation",
            organization: "DefaultCollection",
            project: "Desktop",
            name: "OpenDucktor",
          },
        },
      },
    };
    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState(initialRepoConfig);
      return createElement(
        "div",
        null,
        createElement("output", { "data-testid": "azure-config" }, JSON.stringify(repoConfig)),
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onGitProviderValidationChange,
          onUpdateSelectedRepoConfig: setRepoConfig,
        }),
      );
    };
    const rendered = render(
      createElement(QueryProvider, null, createElement(ControlledRepositoryGitSection)),
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Enter manually" }));
      const projectInput = rendered.container.querySelector("#repo-azure-project");
      if (!(projectInput instanceof HTMLInputElement)) throw new Error("Expected project input");
      fireEvent.change(projectInput, { target: { value: "" } });

      expect(projectInput.value).toBe("");
      expect(rendered.container.textContent).not.toContain(
        "expected string to have >=1 characters",
      );
      fireEvent.blur(projectInput);
      expect(rendered.container.textContent).toContain("Project is required.");
      expect(screen.getByTestId("azure-config").textContent).toContain(
        '"project":"Desktop","name":"OpenDucktor"',
      );

      fireEvent.change(projectInput, { target: { value: "Desktop" } });
      fireEvent.click(screen.getByRole("button", { name: /Advanced remote mappings/ }));
      fireEvent.click(screen.getByRole("button", { name: "Add mapping" }));
      expect(onGitProviderValidationChange.mock.lastCall?.[0]).toBeGreaterThan(0);
      const remoteName = rendered.container.querySelector("#repo-azure-mapping-0-remoteName");
      const fetchUrl = rendered.container.querySelector("#repo-azure-mapping-0-fetchUrl");
      const pushUrls = rendered.container.querySelector("#repo-azure-mapping-0-pushUrls");
      if (
        !(remoteName instanceof HTMLInputElement) ||
        !(fetchUrl instanceof HTMLInputElement) ||
        !(pushUrls instanceof HTMLTextAreaElement)
      ) {
        throw new Error("Expected explicit remote mapping fields");
      }
      fireEvent.change(remoteName, { target: { value: "azure" } });
      fireEvent.change(fetchUrl, { target: { value: "git@work:team/repo" } });
      fireEvent.change(pushUrls, {
        target: { value: "git@work:team/repo\nssh://work/team/repo" },
      });

      expect(screen.getByTestId("azure-config").textContent).toContain('"remoteName":"azure"');
      expect(screen.getByTestId("azure-config").textContent).toContain(
        '"pushUrls":["git@work:team/repo","ssh://work/team/repo"]',
      );
      expect(onGitProviderValidationChange).toHaveBeenLastCalledWith(0);
    } finally {
      rendered.unmount();
    }
  });

  test("shows duplicate Azure remote names and reports a save validation error", () => {
    const onGitProviderValidationChange = mock((_errorCount: number) => {});
    const repository = {
      providerId: "azure_devops" as const,
      deployment: "services" as const,
      serviceUrl: "https://dev.azure.com",
      organization: "OpenDucktor",
      project: "Desktop",
      name: "app",
    };
    const initialRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository,
          settings: {
            remoteMappings: [
              {
                remoteName: "origin",
                fetchUrl: "git@one:repo",
                pushUrls: ["git@one:repo"],
                repository,
              },
              {
                remoteName: "backup",
                fetchUrl: "git@two:repo",
                pushUrls: ["git@two:repo"],
                repository,
              },
            ],
          },
        },
      },
    };
    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState(initialRepoConfig);
      return createElement(RepositoryGitSection, {
        selectedCheckout: REPO_CHECKOUT,
        selectedRepoConfig: repoConfig,
        providerState: { status: "draft" },
        disabled: false,
        onDetectGithubRepository: async () => null,
        onGitProviderValidationChange,
        onUpdateSelectedRepoConfig: setRepoConfig,
      });
    };
    const rendered = render(
      createElement(QueryProvider, null, createElement(ControlledRepositoryGitSection)),
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Enter manually" }));
      const secondRemoteName = rendered.container.querySelector("#repo-azure-mapping-1-remoteName");
      if (!(secondRemoteName instanceof HTMLInputElement)) {
        throw new Error("Expected the second remote name field");
      }
      fireEvent.change(secondRemoteName, { target: { value: " origin " } });
      fireEvent.blur(secondRemoteName);

      expect(rendered.container.textContent).toContain(
        "Each remote mapping needs a different name.",
      );
      expect(onGitProviderValidationChange).toHaveBeenLastCalledWith(1);
    } finally {
      rendered.unmount();
    }
  });

  test("clears Azure mappings and HTTP consent when detection changes repository", async () => {
    const oldRepository = {
      providerId: "azure_devops" as const,
      deployment: "server" as const,
      serviceUrl: "http://azure.example.test/installation",
      organization: "DefaultCollection",
      project: "Desktop",
      name: "OpenDucktor",
    };
    const initialRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: false,
          autoDetected: false,
          repository: oldRepository,
          settings: {
            remoteMappings: [
              {
                remoteName: "origin",
                fetchUrl:
                  "http://azure.example.test/installation/DefaultCollection/Desktop/_git/OpenDucktor",
                pushUrls: [
                  "http://azure.example.test/installation/DefaultCollection/Desktop/_git/OpenDucktor",
                ],
                repository: oldRepository,
              },
            ],
            httpConsentCollectionUrl: "http://azure.example.test/installation/DefaultCollection",
          },
        },
      },
    };
    const connection = createTestClientConnection({
      client: {
        workspaceDetectAzureDevOpsRepository: mock(async () => ({
          providerId: "azure_devops" as const,
          deployment: "services" as const,
          serviceUrl: "https://dev.azure.com",
          organization: "OpenDucktor",
          project: "Desktop",
          name: "app",
        })),
      },
    });

    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState(initialRepoConfig);
      return createElement(
        "div",
        null,
        createElement("output", { "data-testid": "azure-config" }, JSON.stringify(repoConfig)),
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: setRepoConfig,
        }),
      );
    };
    const rendered = render(
      createElement(QueryProvider, { connection }, createElement(ControlledRepositoryGitSection)),
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Detect remote" }));

      await waitFor(() => {
        expect(screen.getByTestId("azure-config").textContent).toContain(
          '"organization":"OpenDucktor"',
        );
      });
      expect(screen.getByTestId("azure-config").textContent).not.toContain("remoteMappings");
      expect(screen.getByTestId("azure-config").textContent).not.toContain(
        "httpConsentCollectionUrl",
      );
    } finally {
      rendered.unmount();
    }
  });

  test("does not send a PAT when HTTP consent is only in the unsaved draft", async () => {
    const repository = {
      providerId: "azure_devops" as const,
      deployment: "server" as const,
      serviceUrl: "http://azure.example.test/installation",
      organization: "DefaultCollection",
      project: "Desktop",
      name: "OpenDucktor",
    };
    const repoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository,
          settings: {
            httpConsentCollectionUrl: "http://azure.example.test/installation/DefaultCollection",
          },
        },
      },
    };
    const savedProvider = { ...repoConfig.git.provider!, settings: undefined };
    const replacePat = mock(async () => ({ status: "connected" as const, account: null }));
    const connection = createTestClientConnection({
      client: {
        workspaceGetAzureDevOpsConnection: async () => ({ status: "disconnected" }),
        workspaceReplaceAzureDevOpsPat: replacePat,
      },
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          providerState: {
            status: "loaded",
            context: {
              descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
              config: savedProvider,
              health: {
                providerId: "azure_devops",
                enabled: true,
                available: false,
                reason: "Not connected.",
                executablePath: null,
                version: null,
                authenticated: false,
                account: null,
                repositoryMappingValid: true,
              },
            },
          },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: () => repoConfig,
        }),
      ),
    );

    try {
      const patInput = screen.getByLabelText("Personal access token");
      fireEvent.change(patInput, { target: { value: "secret" } });
      const button = screen.getByRole("button", { name: "Save and validate PAT" });
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
      expect(replacePat).not.toHaveBeenCalled();
      expect(screen.getByText(/Confirm the HTTP connection in Repository/)).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("keeps the entered PAT when Azure DevOps rejects its validation", async () => {
    const azureRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "server",
            serviceUrl: "https://azure.example.test/installation",
            organization: "DefaultCollection",
            project: "Desktop",
            name: "OpenDucktor",
          },
        },
      },
    };
    const replacePat = mock(async () => {
      throw new Error("Azure DevOps rejected the PAT.");
    });
    const connection = createTestClientConnection({
      client: {
        workspaceGetAzureDevOpsConnection: async () => ({
          status: "disconnected",
        }),
        workspaceReplaceAzureDevOpsPat: replacePat,
      },
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: azureRepoConfig,
          providerState: {
            status: "loaded",
            context: {
              descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
              config: azureRepoConfig.git.provider!,
              health: {
                providerId: "azure_devops",
                enabled: true,
                available: false,
                reason: "Not connected.",
                executablePath: null,
                version: null,
                authenticated: false,
                account: null,
                repositoryMappingValid: true,
              },
            },
          },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: () => azureRepoConfig,
        }),
      ),
    );

    try {
      const patInput = screen.getByLabelText("Personal access token");
      if (!(patInput instanceof HTMLInputElement)) throw new Error("Expected PAT input");
      const savePatButton = screen.getByRole("button", {
        name: "Save and validate PAT",
      });
      if (!(savePatButton instanceof HTMLButtonElement)) throw new Error("Expected PAT button");
      fireEvent.change(patInput, { target: { value: "rejected-pat" } });
      expect(patInput.value).toBe("rejected-pat");
      await waitFor(() => {
        const currentButton = screen.getByRole("button", {
          name: "Save and validate PAT",
        });
        if (!(currentButton instanceof HTMLButtonElement)) throw new Error("Expected PAT button");
        expect(currentButton.disabled).toBe(false);
      });
      fireEvent.click(screen.getByRole("button", { name: "Save and validate PAT" }));

      await waitFor(() => expect(replacePat).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("rejected"));
      expect(patInput.value).toBe("rejected-pat");
    } finally {
      rendered.unmount();
    }
  });

  test("shows a saved PAT and checks the provider again before a slow connection refresh finishes", async () => {
    const azureRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "server",
            serviceUrl: "https://azure.example.test/installation",
            organization: "DefaultCollection",
            project: "Desktop",
            name: "OpenDucktor",
          },
        },
      },
    };
    const slowRefresh = Promise.withResolvers<{ status: "connected"; account: null }>();
    let patSaved = false;
    const replacePat = mock(async () => {
      patSaved = true;
      return { status: "connected" as const, account: null };
    });
    const readProviderContext = mock(async () => null);
    const connection = createTestClientConnection({
      client: {
        workspaceGetGitProviderContext: readProviderContext,
        workspaceGetAzureDevOpsConnection: mock(() =>
          patSaved ? slowRefresh.promise : Promise.resolve({ status: "disconnected" as const }),
        ),
        workspaceReplaceAzureDevOpsPat: replacePat,
      },
    });
    // Another view, such as the Git panel, shows the provider state of this workspace.
    const stopProviderView = new QueryObserver(
      connection.queryClient,
      repositoryGitProviderContextQueryOptions({ workspaceId: baseRepoConfig.workspaceId }),
    ).subscribe(() => {});
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: azureRepoConfig,
          providerState: {
            status: "loaded",
            context: {
              descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
              config: azureRepoConfig.git.provider!,
              health: {
                providerId: "azure_devops",
                enabled: true,
                available: false,
                executablePath: null,
                version: null,
                authenticated: false,
                account: null,
                repositoryMappingValid: true,
              },
            },
          },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: () => azureRepoConfig,
        }),
      ),
    );

    try {
      const patInput = await screen.findByLabelText("Personal access token");
      const setupCard = screen.getByRole("region", { name: "Azure DevOps setup" });
      fireEvent.change(patInput, { target: { value: "valid-pat" } });
      fireEvent.click(screen.getByRole("button", { name: "Save and validate PAT" }));
      await waitFor(() => expect(replacePat).toHaveBeenCalledTimes(1));
      expect(replacePat).toHaveBeenCalledWith(
        expect.objectContaining({ targetRunnerId: REPO_CHECKOUT.runnerId }),
      );
      expect(screen.getByText("Connected with a personal access token.")).toBeTruthy();
      expect(screen.getByRole("region", { name: "Azure DevOps setup" })).toBe(setupCard);
      await waitFor(() => expect(readProviderContext).toHaveBeenCalledTimes(2));
    } finally {
      slowRefresh.resolve({ status: "connected", account: null });
      stopProviderView();
      rendered.unmount();
    }
  });

  test("shows an Azure connection read failure without offering a new sign-in", async () => {
    const azureRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: {
        provider: {
          id: "azure_devops",
          enabled: true,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "services",
            serviceUrl: "https://dev.azure.com",
            organization: "OpenDucktor",
            project: "Desktop",
            name: "app",
          },
        },
      },
    };
    let failRead = true;
    const connection = createTestClientConnection({
      client: {
        workspaceGetAzureDevOpsConnection: async () => {
          if (failRead) throw new Error("Credential store unavailable");
          return { status: "disconnected" };
        },
      },
    });
    const rendered = render(
      createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: azureRepoConfig,
          providerState: {
            status: "loaded",
            context: {
              descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
              config: azureRepoConfig.git.provider!,
              health: {
                providerId: "azure_devops",
                enabled: true,
                available: false,
                reason: "Not connected.",
                executablePath: null,
                version: null,
                authenticated: false,
                account: null,
                repositoryMappingValid: true,
              },
            },
          },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: () => azureRepoConfig,
        }),
      ),
    );

    try {
      await waitFor(() =>
        expect(rendered.container.textContent).toContain("Credential store unavailable"),
      );
      expect(screen.getByRole("button", { name: "Retry connection read" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
      failRead = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry connection read" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy(),
      );
    } finally {
      rendered.unmount();
    }
  });

  test("restores the saved GitLab settings after a switch to another provider and back", async () => {
    const savedProvider = {
      id: "gitlab",
      enabled: true,
      autoDetected: false,
      repository: {
        providerId: "gitlab",
        instanceUrl: "https://gitlab.com",
        projectPath: "group/app",
      },
      settings: { accountId: gitlabAccount.accountId },
    } satisfies GitProviderConfig;
    const savedRepoConfig: SettingsRepoConfig = {
      ...baseRepoConfig,
      git: { provider: savedProvider },
    };
    const connection = createTestClientConnection({
      client: { gitlabAccountsList: async () => [gitlabAccount] },
    });
    let latest = savedRepoConfig;
    const ControlledRepositoryGitSection = (): ReturnType<typeof createElement> => {
      const [repoConfig, setRepoConfig] = useState(savedRepoConfig);
      latest = repoConfig;
      return createElement(
        QueryProvider,
        { connection },
        createElement(RepositoryGitSection, {
          selectedCheckout: REPO_CHECKOUT,
          selectedRepoConfig: repoConfig,
          savedGitProvider: savedProvider,
          providerState: { status: "draft" },
          disabled: false,
          onDetectGithubRepository: async () => null,
          onUpdateSelectedRepoConfig: setRepoConfig,
        }),
      );
    };
    const rendered = render(createElement(ControlledRepositoryGitSection));

    try {
      fireEvent.click(screen.getByRole("radio", { name: /GitHub/ }));
      expect(latest.git.provider?.id).toBe("github");

      fireEvent.click(screen.getByRole("radio", { name: /GitLab/ }));
      expect(latest.git.provider).toEqual(savedProvider);
      await waitFor(() =>
        expect(screen.getByLabelText("Project path")).toHaveProperty("value", "group/app"),
      );
    } finally {
      rendered.unmount();
    }
  });
});
