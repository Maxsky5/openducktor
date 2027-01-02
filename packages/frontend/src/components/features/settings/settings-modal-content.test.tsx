import { PROMPT_HOME_VIEW } from "./settings-prompt-owners";
import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { describe, expect, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  GITHUB_PROVIDER_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RepositoryGitProviderContext,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { act, createElement, useState } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { QueryProvider } from "@/test-utils/query-provider";
import { repositoryGitProviderContextQueryKeys } from "@openducktor/frontend-core/queries/git-provider-context";
import {
  createHostRuntimeStatusContextValue,
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { runnerUnavailable } from "@openducktor/frontend-core/connection/runner-selection";
import { SettingsMachine } from "./settings-machine";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import type { RepositorySectionId } from "./settings-modal-constants";
import { SettingsModalContent } from "./settings-modal-content";
import { EMPTY_PROMPT_VALIDATION_STATE } from "./settings-modal-controller.types";
import {
  testRunnerChoice,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";

const createMockController = (snapshot: SettingsSnapshot) => ({
  machine: testRunnerChoice(),
  machineDirty: false,
  hasUnsavedChanges: false,
  chooseMachine: () => {},
  customAgentRoleValidationState: { errorsById: {}, totalErrorCount: 0 },
  updateCustomAgentRoles: () => {},
  discardDraft: () => {},
  retainDraft: () => {},
  isLoadingSettings: false,
  isLoadingRuntimeDefinitions: false,
  isLoadingRuntimeExecutables: false,
  isCheckingRuntimeExecutables: false,
  isSaving: false,
  runtimeReview: null,
  confirmRuntimeReview: () => {},
  cancelRuntimeReview: () => {},
  settingsError: null,
  runtimeDefinitionsError: null,
  runtimeExecutablesError: null,
  runtimeDiscoveryError: null,
  runtimeExecutableValidation: {
    results: [],
    checkingRuntimeKinds: [],
    error: null,
    refetch: async () => {},
  },
  saveError: null,
  savedSettings: snapshot,
  snapshotDraft: snapshot,
  runtimeDefinitions: [],
  availableRuntimeDefinitions: [],
  getCatalogForRuntime: () => null,
  catalogResources: [],
  favoriteState: createFavoriteStateFixture(),
  workspaces: [],
  workspaceIds: [],
  selectedWorkspaceId: null,
  selectedRepoConfig: null,
  repositorySharing: null,
  savedSelectedRepoGitProvider: null,
  requiredWorkspaceSelectionUnresolved: false,
  requiredWorkspaceId: null,
  selectedWorkspace: null,
  selectedAccess: null,
  selectedCheckout: null,
  selectedRepoBranches: [],
  isLoadingSelectedRepoBranches: false,
  selectedRepoBranchesError: null,
  promptValidationState: EMPTY_PROMPT_VALIDATION_STATE,
  openCodePermissionErrorCount: 0,
  worktreeCopyPathErrorCount: 0,
  reusablePromptValidationState: { errorsById: {}, totalErrorCount: 0 },
  runtimeAvailabilityValidationState: {
    warningsByWorkspaceId: {},
    runtimeExecutableErrors: [],
    totalErrorCount: 0,
  },
  hasUnacknowledgedCodexDangerousSettings: false,
  claudeSettingsSaveError: null,
  requiresClaudeDangerAcknowledgement: false,
  isClaudeDangerAcknowledged: false,
  setClaudeDangerAcknowledged: () => {},
  requiresCodexDangerAcknowledgement: false,
  isCodexDangerAcknowledged: false,
  selectedRepoPromptValidationErrors: {},
  selectedRepoPromptValidationErrorCount: 0,
  settingsSectionErrorCountById: {
    "keyboard-shortcuts": 0,
    general: 0,
    "remote-access": 0,
    runners: 0,
    git: 0,
    models: 0,
    runtimes: 0,
    repositories: 0,
    prompts: 0,
    "reusable-prompts": 0,
    "custom-agent-roles": 0,
    appearance: 0,
    chat: 0,
    notifications: 0,
    kanban: 0,
    autopilot: 0,
  },
  setSelectedWorkspaceId: () => {},
  retrySelectedRepoBranchesLoad: () => {},
  retrySettings: () => {},
  retryRuntimeDefinitions: async () => [],
  checkRuntimeExecutablesAgain: async () => {},
  detectSelectedRepoGithubRepository: async () => null,
  setGitProviderValidationErrorCount: () => {},
  updateSelectedRepoConfig: () => {},
  updateGlobalGitConfig: () => {},
  updateGlobalSystemSettings: () => {},
  updateGlobalChatSettings: () => {},
  updateNotificationSettings: () => {},
  updateGlobalAppearanceSettings: () => {},
  updateAgentRuntimes: () => {},
  updateRuntimeProfiles: () => {},
  runtimeProfiles: {
    draft: [],
    baseline: undefined,
    supportsRuntimeProfiles: true,
    secretValues: new Map(),
    validation: { byProfileId: {}, errors: [], totalErrorCount: 0, firstInvalidKind: null },
    confirmEntries: null,
    confirm: () => {},
    cancelConfirm: () => {},
    updateProfiles: () => {},
    setSecretValues: () => {},
    setActiveIncompleteEnvironmentRow: () => {},
  },
  setCodexDangerAcknowledged: () => {},
  updateReusablePrompts: () => {},
  updateGlobalKanbanSettings: () => {},
  updateGlobalAutopilotSettings: () => {},
  savedAutopilotError: null,
  updateGlobalPromptLayers: () => {},
  updateRepoPromptLayers: () => {},
  updateSelectedRepoModel: () => {},
  submit: async () => true,
});

const contentProps = {
  repositorySection: "configuration" as const,
  globalPromptView: PROMPT_HOME_VIEW,
  repoPromptView: PROMPT_HOME_VIEW,
  selectedReusablePromptId: null,
  selectedCustomAgentRoleId: null,
  onSelectedCustomAgentRoleIdChange: () => {},
  isInteractionDisabled: false,
  onRepositorySectionChange: () => {},
  onGlobalPromptViewChange: () => {},
  onRepoPromptViewChange: () => {},
  onSelectedReusablePromptIdChange: () => {},
};

describe("settings modal content", () => {
  test("keeps a removed workspace draft selectable and its text available to copy", async () => {
    const liveWorkspace = createWorkspaceRecordFixture({
      workspaceId: "live",
      workspaceName: "Live repository",
    });
    const snapshot = createSettingsSnapshotFixture({
      workspaces: {
        live: {
          ...createRepoSettingsConfigFixture("live", "/live"),
          workspaceName: "Live repository",
        },
        removed: {
          ...createRepoSettingsConfigFixture("removed", "/removed"),
          workspaceName: "Removed repository",
          hooks: { beforeWorktreeRemoval: ["UNSAVED cleanup command"] },
        },
      },
    });
    const Wrapper = () => {
      const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("removed");
      return createElement(SettingsModalContent, {
        ...contentProps,
        section: "repositories",
        repositorySection: "scripts",
        controller: {
          ...createMockController(snapshot),
          workspaces: [liveWorkspace],
          workspaceIds: ["live", "removed"],
          selectedWorkspaceId,
          selectedWorkspace: selectedWorkspaceId === "live" ? liveWorkspace : null,
          selectedRepoConfig: snapshot.workspaces[selectedWorkspaceId] ?? null,
          setSelectedWorkspaceId,
        },
      });
    };
    const rendered = render(createElement(QueryProvider, null, createElement(Wrapper)));

    try {
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", {
            name: "Repository: Removed repository (unavailable draft)",
          }),
        );
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("option", { name: "Live repository" }));
      });
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Repository: Live repository" }));
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("option", { name: "Removed repository (unavailable draft)" }),
        );
      });

      const cleanupField = screen.getByLabelText<HTMLTextAreaElement>(
        "Before worktree removal script (one command per line)",
      );
      expect(cleanupField.value).toBe("UNSAVED cleanup command");
      expect(cleanupField.disabled).toBe(false);
      expect(screen.getByRole("alert").textContent).toContain("Copy any text you need");
      expect(screen.getByRole("alert").textContent).toContain("Cancel to discard");
    } finally {
      rendered.unmount();
    }
  });

  test("renders repository scripts separately from repository configuration", () => {
    const snapshot = createSettingsSnapshotFixture({
      workspaces: {
        repo: {
          ...createRepoSettingsConfigFixture("repo", "/repo"),
          hooks: { beforeWorktreeRemoval: ["bun run clean"] },
          actions: {
            items: [
              {
                id: "test",
                icon: "test",
                name: "Test",
                command: "bun test",
                runOnWorktreeCreate: false,
                waitBeforeAgentStart: false,
              },
            ],
            defaultActionId: "test",
          },
          worktreeCopyPaths: [".env"],
        },
      },
    });
    const selectedRepoConfig = snapshot.workspaces.repo ?? null;
    const controller = {
      ...createMockController(snapshot),
      workspaceIds: ["repo"],
      selectedWorkspaceId: "repo",
      selectedRepoConfig,
    };
    const baseProps = {
      ...contentProps,
      section: "repositories" as const,
      controller,
    };

    const scriptsHtml = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(SettingsModalContent, { ...baseProps, repositorySection: "scripts" }),
      ),
    );
    const configurationHtml = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(SettingsModalContent, { ...baseProps, repositorySection: "configuration" }),
      ),
    );

    expect(scriptsHtml).toContain("Actions are repository commands");
    expect(scriptsHtml).toContain("Before worktree removal script");
    expect(scriptsHtml).toContain("Files copied to worktrees");
    expect(configurationHtml).not.toContain("Actions are repository commands");
    expect(configurationHtml).not.toContain("Before worktree removal script");
    expect(configurationHtml).not.toContain("Files copied to worktrees");
  });

  test("No project shows only the settings that need no repository", () => {
    const noProject = { ...UNUSED_NO_PROJECT_WORKSPACE, isActive: true };
    const { workspaceId } = noProject;
    const snapshot = createSettingsSnapshotFixture();
    snapshot.workspaces[workspaceId] = {
      ...createRepoSettingsConfigFixture(workspaceId, "/unused"),
      workspaceName: noProject.workspaceName,
      checkouts: [],
    };
    const controller = {
      ...createMockController(snapshot),
      workspaces: [noProject],
      workspaceIds: [workspaceId],
      selectedWorkspaceId: workspaceId,
      selectedWorkspace: noProject,
      selectedRepoConfig: snapshot.workspaces[workspaceId],
    };
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
    const textOf = (repositorySection: RepositorySectionId) =>
      renderToStaticMarkup(
        createElement(
          QueryProvider,
          { connection },
          createElement(SettingsModalContent, {
            ...contentProps,
            section: "repositories",
            repositorySection,
            controller,
          }),
        ),
      );

    const configuration = textOf("configuration");
    expect(configuration).toContain(`value="${workspaceId}"`);
    for (const absent of ["Tile letters", "Branch prefix", ">Git<", 'id="repo-workspace-name"'])
      expect(configuration).not.toContain(absent);
    // The Git section does not exist here, also after a switch from a repository that showed it.
    expect(textOf("git")).toBe(configuration);

    const scripts = textOf("scripts");
    expect(scripts).toContain("Add action");
    expect(scripts).toContain("Environment variables");
    expect(scripts).not.toContain("orktree");

    const agents = textOf("agents");
    expect(agents).toContain("Naming model");
    expect(agents).not.toContain("Agent defaults by role");

    const prompts = textOf("prompts");
    expect(prompts).toContain("Workspace session title");
    for (const absent of ["Branch name", "Agent roles", "Spec, Plan, Build"])
      expect(prompts).not.toContain(absent);
  });

  test("does not show saved provider health for an unsaved repository", () => {
    const savedSnapshot = createSettingsSnapshotFixture();
    savedSnapshot.workspaces.repo = createRepoSettingsConfigFixture("repo", "/repo", {
      id: "github",
      enabled: true,
      autoDetected: false,
      repository: { host: "github.com", owner: "openai", name: "saved" },
    });
    const draftSnapshot = structuredClone(savedSnapshot);
    const draftRepository = draftSnapshot.workspaces.repo!.git.provider!.repository!;
    if (!("name" in draftRepository)) throw new Error("Expected a named repository.");
    draftRepository.name = "draft";
    const workspace = createWorkspaceRecordFixture({ workspaceId: "repo" });
    const controller = {
      ...createMockController(draftSnapshot),
      savedSettings: savedSnapshot,
      workspaces: [workspace],
      workspaceIds: ["repo"],
      selectedWorkspaceId: "repo",
      selectedWorkspace: workspace,
      selectedCheckout: testWorkspaceCheckout("/repo", "repo"),
      selectedRepoConfig: draftSnapshot.workspaces.repo!,
    };
    const connection = createTestClientConnection();
    const { queryClient } = connection;
    queryClient.setQueryData(
      repositoryGitProviderContextQueryKeys.repo({ workspaceId: "repo" }),
      (): RepositoryGitProviderContext => ({
        descriptor: GITHUB_PROVIDER_DESCRIPTOR,
        config: savedSnapshot.workspaces.repo!.git.provider!,
        health: {
          providerId: "github",
          enabled: true,
          available: true,
          executablePath: "gh",
          version: "gh version 2.73.0",
          authenticated: true,
          account: "octocat",
          repositoryMappingValid: true,
        },
      }),
    );

    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        { connection },
        createElement(SettingsModalContent, {
          ...contentProps,
          section: "repositories",
          repositorySection: "git",
          controller,
        }),
      ),
    );

    expect(html).toContain("Save settings to check GitHub health.");
    expect(html).not.toContain("GitHub pull requests are ready");
    expect(html).not.toContain("CLI installed");
  });

  test("shows an actionable state instead of falling back from a required repository", () => {
    const snapshot = createSettingsSnapshotFixture();
    const controller = {
      ...createMockController(snapshot),
      requiredWorkspaceSelectionUnresolved: true,
      requiredWorkspaceId: "missing-repo",
    };
    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(SettingsModalContent, {
          ...contentProps,
          section: "repositories",
          repositorySection: "scripts",
          controller,
        }),
      ),
    );

    expect(html).toContain("Add a repository first");
    expect(html).not.toContain("requested repository is not available");
    expect(html).not.toContain("Choose a repository explicitly or close Settings");
    expect(html).not.toContain("Select a repository to edit repository scripts");
  });

  test("renders appearance section when section is appearance", () => {
    const snapshot = createSettingsSnapshotFixture({
      appearance: { horizontalScrollbarVisibility: "hide", sidebarSessionGrouping: "task" },
    });
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(SettingsModalContent, {
            ...contentProps,
            section: "appearance",
            controller,
          }),
        ),
      ),
    );

    expect(html).toContain("Appearance");
    expect(html).toContain("Preferred Open In tool");
    expect(html).toContain("Theme");
    expect(html).toContain("Horizontal scrollbars");
    expect(html).toContain("System default");
    expect(html).toContain("Show");
    expect(html).toContain("Hide");
  });

  test("renders reusable prompts as a root section", () => {
    const snapshot = createSettingsSnapshotFixture({
      reusablePrompts: [
        {
          id: "prompt-1",
          name: "review",
          description: "Review files",
          content: "Review this:\n$ARGUMENTS",
        },
      ],
    });
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(SettingsModalContent, {
        ...contentProps,
        section: "reusable-prompts",
        selectedReusablePromptId: "prompt-1",
        controller,
      }),
    );

    expect(html).toContain("Reusable prompts");
    expect(html).toContain("review");
    expect(html).toContain("Review files");
  });

  test("renders OpenCode before Codex in Agent Runtimes", () => {
    const controller = {
      ...createMockController(createSettingsSnapshotFixture()),
      runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
      availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    };

    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(SettingsModalContent, {
          ...contentProps,
          section: "runtimes",
          controller,
        }),
      ),
    );

    expect(html.indexOf("OpenCode")).toBeLessThan(html.indexOf("Codex"));
    expect(html).toContain("Codex");
    expect(html).toContain("Disabled");
  });

  test("the runner picker tells why an edit locks it", () => {
    const machine = testRunnerChoice();
    const studio = { ...machine.options[0]!, runnerId: crypto.randomUUID(), displayName: "Studio" };
    const controller = {
      ...createMockController(createSettingsSnapshotFixture()),
      machine: { ...machine, showRunner: true, options: [...machine.options, studio] },
    };
    const connection = createTestClientConnection();
    const page = (machineDirty: boolean) => (
      <QueryProvider connection={connection}>
        <RuntimeDefinitionsContext value={createRuntimeDefinitionsContextValue()}>
          <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
            <SettingsMachine controller={{ ...controller, machineDirty }} />
          </HostRuntimeStatusContext>
        </RuntimeDefinitionsContext>
      </QueryProvider>
    );
    const view = render(page(false));
    expect(screen.getByRole("status").textContent).toBe("");
    view.rerender(page(true));
    expect(screen.getByRole("status").textContent).toBe(
      "Save or cancel your changes to switch runners.",
    );
    view.unmount();
  });

  test("the runner picker of Agent runtimes stays while its runner loads or is offline", () => {
    const machine = testRunnerChoice();
    const local = machine.options[0]!;
    const studio = { ...local, runnerId: crypto.randomUUID(), displayName: "Studio" };
    const choice = { ...machine, showRunner: true, options: [local, studio] };
    const offline = { ...studio, status: "offline" as const };
    const ready = {
      ...createMockController(createSettingsSnapshotFixture()),
      machine: choice,
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    };
    const connection = createTestClientConnection();
    const page = (controller: Parameters<typeof SettingsModalContent>[0]["controller"]) => (
      <QueryProvider connection={connection}>
        <RuntimeDefinitionsContext value={createRuntimeDefinitionsContextValue()}>
          <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
            <SettingsModalContent {...contentProps} section="runtimes" controller={controller} />
          </HostRuntimeStatusContext>
        </RuntimeDefinitionsContext>
      </QueryProvider>
    );
    const view = render(page(ready));
    try {
      const picker = screen.getByRole("button", { name: "Runner" });
      expect(screen.getByRole("tab", { name: /OpenCode/ })).toBeTruthy();

      view.rerender(page({ ...ready, snapshotDraft: null }));
      expect(screen.queryByRole("tab")).toBeNull();
      expect(screen.getByRole("button", { name: "Runner" })).toBe(picker);

      const reason = runnerUnavailable(offline);
      view.rerender(
        page({
          ...ready,
          machine: { ...choice, runner: offline, runnerId: offline.runnerId, ready: false, reason },
        }),
      );
      expect(screen.getByRole("heading", { name: "Studio is offline" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Runner" })).toBe(picker);
    } finally {
      view.unmount();
    }
  });

  test("renders kanban section when section is kanban", () => {
    const snapshot = createSettingsSnapshotFixture({
      kanban: { doneVisibleDays: 7, emptyColumnDisplay: "collapsed", taskCardView: "compact" },
    });
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(SettingsModalContent, {
        ...contentProps,
        section: "kanban",
        controller,
      }),
    );

    expect(html).toContain("Kanban settings");
    expect(html).toContain("Done tasks visible for");
    expect(html).toContain("Empty columns");
    expect(html).toContain("Show empty columns, hide them");
    expect(html).toContain('value="7"');
  });

  test("renders autopilot section when section is autopilot", () => {
    const snapshot = createSettingsSnapshotFixture();
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(
        QueryProvider,
        null,
        createElement(SettingsModalContent, {
          ...contentProps,
          section: "autopilot",
          controller,
        }),
      ),
    );

    expect(html).toContain("Autopilot");
    expect(html).toContain("When a task progresses to Spec Ready");
  });

  test("renders prompts section when section is prompts", () => {
    const snapshot = createSettingsSnapshotFixture();
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(SettingsModalContent, {
        ...contentProps,
        section: "prompts",
        controller,
      }),
    );

    expect(html).toContain("System prompts");
    expect(html).toContain("Agent roles");
    expect(html).toContain("Spec, Plan, Build");
  });

  test("renders git section when section is git", () => {
    const snapshot = createSettingsSnapshotFixture();
    const controller = createMockController(snapshot);

    const html = renderToStaticMarkup(
      createElement(SettingsModalContent, {
        ...contentProps,
        section: "git",
        controller,
      }),
    );

    expect(html).toContain("Git defaults");
  });
});

const renderToStaticMarkup = (element: Parameters<typeof renderMarkup>[0]) =>
  renderMarkup(<WorkflowTestProvider>{element}</WorkflowTestProvider>);
