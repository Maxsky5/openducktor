/** A Scripts section of Settings with the sharing of its repository, for the sharing tests. */
import {
  type AgentModelDefault,
  settingsRepoConfigSchema,
  type RepoSharedSettingsReview,
  type RunnersListResult,
  type SettingsRepoConfig,
  type SharedRepoSettingsFile,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { RepositoryScriptsSection } from "../settings-repository-scripts-section";
import { SharingControl } from "./sharing-control";
import { RepositorySharingScope } from "./repository-sharing-scope";
import { type RepositorySharing, useRepositorySharing } from "./use-repository-sharing";

export const scope = { workspaceId: "repo" };

export const settingsReview = (
  values: SharedRepoSettingsFile,
  overrides: Partial<RepoSharedSettingsReview> = {},
): RepoSharedSettingsReview => ({
  workspaceId: "repo",
  runnerId: TEST_RUNNER_ID,
  repoPath: "/repo",
  settingsPath: "/repo/.openducktor.json",
  workflowsPath: "/repo/.openducktor/workflows",
  trust: "trusted",
  reviewRevision: "review-1",
  settings: { state: "valid", revision: "file-1", values },
  commands: { digest: "commands-1", items: [] },
  workflows: [],
  overrides: {},
  local: {},
  effective: {
    environment: {},
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    agentDefaults: {},
    promptOverrides: {},
    promptAppends: {},
    actions: { items: [], defaultActionId: null },
    hooks: { beforeWorktreeRemoval: [] },
    worktreeCopyPaths: [],
  },
  sources: [],
  blocked: null,
  inactive: [],
  ...overrides,
});

export const localConfig = (overrides: Partial<SettingsRepoConfig> = {}): SettingsRepoConfig => ({
  ...settingsRepoConfigSchema.parse({
    workspaceId: "repo",
    workspaceName: "Repo",
    environment: {},
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
    defaultTargetBranch: { remote: "origin", branch: "main" },
  }),
  ...overrides,
});

export const harnessWorkspace = createWorkspaceRecordFixture({
  ...scope,
  checkouts: testWorkspaceRecordCheckouts(),
});

type Harness = {
  local: SettingsRepoConfig;
  saveError: string | null;
  /** The edit of the sections, for a setting that the Scripts section does not show. */
  update: RepositorySharing["update"];
};
type HarnessState = { current: Harness };

/** The Scripts section of Settings with the sharing of its repository and one Save. */
function SharingHarness({
  initial,
  state,
  catalog,
  runners,
  inheritedModel,
}: {
  initial: SettingsRepoConfig;
  runners: RunnersListResult;
  /** The runtime catalog of every runtime, or null when none loaded. */
  catalog: AgentModelCatalog | null;
  /** The default model that the repository inherits. Its control shows with it. */
  inheritedModel?: AgentModelDefault | undefined;
  /** What the test reads: the latest local settings and save error. */
  state: HarnessState;
}): ReactElement {
  const [local, setLocal] = useState(initial);
  const sharing = useRepositorySharing({
    open: true,
    readFiles: true,
    workspace: { ...scope, runnerId: TEST_RUNNER_ID, repoPath: "/repo" },
    local,
    updateLocal: setLocal,
  });
  // The test reads the rendered settings.
  state.current.local = local;
  state.current.update = sharing.update;
  return (
    <RepositorySharingScope
      sharing={sharing.selected}
      disabled={false}
      getCatalogForRuntime={() => catalog}
    >
      <RepositoryScriptsSection
        selectedRepoConfig={sharing.view ?? local}
        repositoryRunner={{
          runner: runners.runners[0]!,
          workspace: harnessWorkspace,
          disabled: false,
        }}
        loadingState={{ isLoadingSettings: false, isSaving: false }}
        onUpdateSelectedRepoConfig={sharing.update}
      />
      {inheritedModel ? (
        <SharingControl
          target={{ name: "defaultModel" }}
          label="Default model"
          inherited={inheritedModel}
        />
      ) : null}
      <p>{sharing.dirty ? "Repository edits" : "No repository edits"}</p>
      <button
        type="button"
        onClick={() =>
          void sharing.save().catch((error) => {
            state.current.saveError = errorMessage(error);
          })
        }
      >
        Save shared
      </button>
    </RepositorySharingScope>
  );
}

export const renderHarness = (
  client: Partial<HostClient>,
  initial: SettingsRepoConfig = localConfig(),
  options: {
    catalog?: AgentModelCatalog;
    runners?: RunnersListResult;
    inheritedModel?: AgentModelDefault;
  } = {},
) => {
  const state: HarnessState = {
    current: { local: initial, saveError: null, update: () => undefined },
  };
  const host = createTestHostConnection({ client });
  const connection = createTestClientConnection({ host });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  const runners = options.runners ?? testRunnersList();
  connection.queryClient.setQueryData(runnerQueryKeys.list, runners);
  render(
    <QueryProvider connection={connection}>
      <SharingHarness
        initial={initial}
        state={state}
        catalog={options.catalog ?? null}
        runners={runners}
        inheritedModel={options.inheritedModel}
      />
    </QueryProvider>,
  );
  return state;
};

export const openSharingMenu = async (name: RegExp) => {
  fireEvent.keyDown(await screen.findByRole("button", { name }), { key: "Enter" });
  return screen.findByRole("menu");
};
