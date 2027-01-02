import {
  testRunnersList,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { describe, expect, type Mock, mock, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  type AzureDevOpsRepository,
  CLAUDE_RUNTIME_DESCRIPTOR,
  GITLAB_ACCOUNT_REFUSED_REASON,
  NO_PROJECT_WORKSPACE_ID,
  type GitlabAccount,
  type RunnersListResult,
  type RuntimeDescriptor,
  type SettingsSnapshot,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { type PropsWithChildren, useMemo } from "react";
import { type HostClient, HostInvokeError } from "@openducktor/host-client";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  useWorkspacePreviewTransitionGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "@/components/layout/workspace-preview-transition-guard";
import { MemoryRouter, useLocation } from "react-router";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { DirtyFileTabs } from "@/test-utils/dirty-file-tabs";
import { mockDialogExitMotion } from "@/test-utils/dialog-exit-motion";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  type LocalWorkspaceDetails,
  localOnlyProviderSetupClient,
  localOnlyWorkspaceDetails,
} from "@/test-utils/workspace-provider-setup-fixture";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { OpenRepositoryModal, type OpenRepositoryModalView } from "./open-repository-modal";
import {
  effectiveRepoConfigFixture,
  repoConfigFixture,
} from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";

const allowTransition = (apply: () => Promise<boolean>): void => {
  void apply();
};

const record = (input: Omit<LocalWorkspaceDetails, "defaultTargetBranch">): WorkspaceRecord => ({
  workspaceId: input.workspaceId,
  workspaceName: input.workspaceName,
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkouts: testWorkspaceRecordCheckouts(input.repoPath),
});

const closedRecord = (input: Partial<Parameters<typeof record>[0]> = {}): WorkspaceRecord => ({
  ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/old", ...input }),
  isActive: false,
});

/** The setup commit creates the workspace with `createWorkspace`. */
const workspaceState = (
  overrides: Partial<WorkspaceStateContextValue> = {},
  createWorkspace = async (details: LocalWorkspaceDetails) => record(details),
): WorkspaceStateContextValue =>
  createWorkspaceStateFixture({
    workspaces: [],
    activeWorkspace: null,
    commitWorkspaceProviderSetup: async (input) => ({
      workspace: await createWorkspace(localOnlyWorkspaceDetails(input)),
      registrationSaved: true,
      settingsSaved: true,
      credentialsSaved: true,
      phase: "complete",
      error: null,
    }),
    ...overrides,
  });

const runtimeDefinitionsValue = createRuntimeDefinitionsContextValue({
  runtimeDefinitions: [],
  availableRuntimeDefinitions: [],
  refreshRuntimeDefinitions: async () => [],
  loadRepoRuntimeCatalog: async () => ({}),
});

const NO_RUNTIMES: RuntimeDescriptor[] = [];
const runtimeStatus = createHostRuntimeStatusContextValue();

const createModalConnection = (
  client: Partial<HostClient> = {},
  runners = testRunnersList(),
  settings = createSettingsSnapshotFixture(),
) => {
  const connection = createTestClientConnection({
    client: { ...localOnlyProviderSetupClient(), ...client },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  // The folder picker lists the folders of the embedded runner.
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, runners);
  connection.queryClient.setQueryData(filesystemQueryKeys.directory(TEST_RUNNER_ID), {
    currentPath: "/repo",
    currentPathIsGitRepo: true,
    parentPath: "/",
    homePath: "/repo",
    entries: [],
  });
  connection.queryClient.setQueryData(settingsSnapshotQueryOptions().queryKey, settings);
  return connection;
};

function CurrentAddress() {
  const { pathname, search } = useLocation();
  return <output aria-label="Address">{`${pathname}${search}`}</output>;
}

function ModalProviders({
  connection,
  state,
  runtimeDefinitions = NO_RUNTIMES,
  children,
}: PropsWithChildren<{
  connection: ReturnType<typeof createModalConnection>;
  state: WorkspaceStateContextValue;
  runtimeDefinitions?: RuntimeDescriptor[] | undefined;
}>) {
  const definitions = useMemo(
    () => ({ ...runtimeDefinitionsValue, runtimeDefinitions }),
    [runtimeDefinitions],
  );
  return (
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext.Provider value={definitions}>
        <HostRuntimeStatusContext value={runtimeStatus}>
          <WorkspaceStateContext.Provider value={state}>
            <MemoryRouter>
              <WorkspacePreviewTransitionGuardProvider>
                <VisibleSessionTargetProvider>{children}</VisibleSessionTargetProvider>
              </WorkspacePreviewTransitionGuardProvider>
              <CurrentAddress />
            </MemoryRouter>
          </WorkspaceStateContext.Provider>
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext.Provider>
    </ClientConnectionProvider>
  );
}

const renderModal = ({
  state = workspaceState(),
  onOpenChange = () => {},
  requestTransition = allowTransition,
  initialView,
  client,
  runners,
  settings,
  runtimeDefinitions,
}: {
  state?: WorkspaceStateContextValue;
  onOpenChange?: (open: boolean) => void;
  requestTransition?: Parameters<typeof OpenRepositoryModal>[0]["requestTransition"];
  initialView?: OpenRepositoryModalView;
  client?: Partial<HostClient>;
  runners?: RunnersListResult;
  settings?: SettingsSnapshot;
  runtimeDefinitions?: RuntimeDescriptor[];
} = {}) => {
  const connection = createModalConnection(client, runners, settings);
  const tree = (isOpen: boolean) => (
    <ModalProviders connection={connection} state={state} runtimeDefinitions={runtimeDefinitions}>
      <OpenRepositoryModal
        open={isOpen}
        initialView={initialView}
        onOpenChange={onOpenChange}
        requestTransition={requestTransition}
      />
    </ModalProviders>
  );
  const view = render(tree(true));

  return {
    ...view,
    connection,
    rerenderOpen: (nextOpen: boolean) => view.rerender(tree(nextOpen)),
  };
};

function GuardedModal() {
  const { run } = useWorkspacePreviewTransitionGuard();
  return <OpenRepositoryModal open onOpenChange={() => {}} requestTransition={run} />;
}

const renderGuardedModal = (state: WorkspaceStateContextValue) => {
  return render(
    <ModalProviders connection={createModalConnection()} state={state}>
      <GuardedModal />
      <DirtyFileTabs rootPath="/repo" />
    </ModalProviders>,
  );
};

const refusedAccount = (message: string) =>
  new HostInvokeError(message, null, undefined, undefined, {
    reason: GITLAB_ACCOUNT_REFUSED_REASON,
  });

const chooseRepository = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
  await screen.findByLabelText("Workspace name");
};
const continueToModels = async () => {
  const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  return screen.findByRole("button", { name: "Create workspace" });
};

const gitlabAccount = (username: string, userId = 1): GitlabAccount => ({
  accountId: crypto.randomUUID(),
  instanceUrl: "https://gitlab.com",
  userId,
  username,
  displayName: `${username} name`,
  authKind: "token",
  tokenExpiresAt: null,
});
const apiEntry = { name: "engineering/api", url: "https://gitlab.com/engineering/api.git" };
type ListRepositories = HostClient["listCloneRepositories"];
/** The searches that a user choice starts. The clone form itself reads GitHub, which asks nothing. */
const chosenSearches = (list: Mock<ListRepositories>) =>
  list.mock.calls.flatMap(([input]) => (input.provider === "github" ? [] : [input]));
const openGitlabSearch = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
};

const azureRepository = (organization: string, name: string): AzureDevOpsRepository => ({
  providerId: "azure_devops",
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization,
  project: "shop",
  name,
});

/** A host with two open Azure DevOps workspaces and a closed one. */
const azureFixture = () => {
  const ids: string[] = [];
  const lists = new Map<string, string>();
  return {
    ids,
    read: mock<HostClient["workspaceGetAzureDevOpsConnection"]>(async () => ({
      status: "connected",
      account: "alice@contoso.com",
    })),
    open: mock<HostClient["azureOrganizationConnectionOpen"]>(async ({ organization, source }) => {
      const connectionId = crypto.randomUUID();
      ids.push(connectionId);
      lists.set(connectionId, source.kind === "workspace" ? source.workspaceId : organization);
      return {
        connectionId,
        organization,
        state: { status: "connected", account: "alice@contoso.com" },
      };
    }),
    discard: mock<HostClient["azureOrganizationConnectionDiscard"]>(async () => {}),
    list: mock<ListRepositories>(async (input) => {
      if (input.provider !== "azure_devops") throw new Error("Unexpected provider");
      return [
        {
          name: `${lists.get(input.connectionId)}/api`,
          url: "https://dev.azure.com/contoso/shop/_git/api",
        },
      ];
    }),
  };
};

const renderAzureModal = (
  azure: ReturnType<typeof azureFixture>,
  client: Partial<HostClient> = {},
  names = ["Shop", "Labs", "Archive"],
) => {
  const workspaces = names.map((name) =>
    record({ workspaceId: name.toLowerCase(), workspaceName: name, repoPath: `/${name}` }),
  );
  return renderModal({
    settings: createSettingsSnapshotFixture({
      workspaces: Object.fromEntries(
        workspaces.map(({ workspaceId, workspaceName }) => [
          workspaceId,
          repoConfigFixture({
            workspaceId,
            workspaceName,
            git: {
              provider: {
                id: "azure_devops",
                enabled: true,
                autoDetected: false,
                repository: azureRepository("contoso", workspaceId),
              },
            },
          }),
        ]),
      ),
    }),
    client: {
      workspaceCatalogGet: async () => ({
        catalogRevision: 1,
        openWorkspaces: workspaces.slice(0, 2),
        closedWorkspaces: workspaces.slice(2),
        incompleteRemovals: [],
      }),
      filesystemResolvePath: async () => null,
      workspaceGetAzureDevOpsConnection: azure.read,
      azureOrganizationConnectionOpen: azure.open,
      azureOrganizationConnectionDiscard: azure.discard,
      listCloneRepositories: azure.list,
      ...client,
    },
  });
};
const openAzureSearch = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  fireEvent.click(screen.getByRole("button", { name: "Azure DevOps" }));
};

describe("OpenRepositoryModal", () => {
  test.each([{ closed: false }, { closed: true }])(
    "starts a No project draft without an open workspace, closed workspaces=$closed",
    async ({ closed }) => {
      const selectWorkspace = mock<WorkspaceStateContextValue["selectWorkspace"]>(
        async (_workspaceId, onSelected) => onSelected?.(),
      );
      const closedWorkspace = record({
        workspaceId: "old",
        workspaceName: "Old",
        repoPath: "/old",
      });
      const onOpenChange = mock((_open: boolean) => {});
      renderModal({
        state: workspaceState({
          selectWorkspace,
          closedWorkspaces: closed ? [closedWorkspace] : [],
        }),
        onOpenChange,
      });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Continue without a project" })),
      );
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(selectWorkspace.mock.calls[0]?.[0]).toBe(NO_PROJECT_WORKSPACE_ID);
      expect(screen.getByLabelText("Address").textContent).toStartWith(
        `/sessions?workspace=${NO_PROJECT_WORKSPACE_ID}&kind=workspace&draft=`,
      );
    },
  );

  test("offers only repositories beside an open workspace", async () => {
    renderModal({
      state: workspaceState({
        workspaces: [record({ workspaceId: "repo", workspaceName: "Repo", repoPath: "/repo" })],
      }),
    });
    await screen.findByRole("button", { name: "Close" });
    expect(screen.queryByRole("button", { name: "Continue without a project" })).toBeNull();
  });

  test("searches with the sole GitLab account and uses the selected SSH address", async () => {
    const alice = gitlabAccount("alice");
    const sshUrl = "git@gitlab.com:engineering/north/star.git";
    const list = mock<ListRepositories>(async () => [
      {
        name: "engineering/north/star",
        url: "https://gitlab.com/engineering/north/star.git",
        sshUrl,
      },
      { name: "engineering/api", url: "https://gitlab.com/engineering/api.git" },
    ]);
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(async () => {
      throw new Error("Cannot reach GitLab.");
    });
    renderModal({
      client: {
        gitlabAccountsList: async () => [alice],
        listCloneRepositories: list,
        workspaceProviderSetupBegin: begin,
        filesystemResolvePath: async () => null,
      },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    await waitFor(() =>
      expect(chosenSearches(list)).toEqual([{ provider: "gitlab", accountId: alice.accountId }]),
    );
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    await screen.findByRole("option", { name: "engineering/api" });
    fireEvent.change(screen.getByPlaceholderText("Search repositories"), {
      target: { value: "star" },
    });
    expect(screen.queryByRole("option", { name: "engineering/api" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "engineering/north/star" }));
    fireEvent.click(screen.getByRole("radio", { name: "SSH" }));
    expect(screen.getByLabelText<HTMLInputElement>("New destination folder").value).toBe(
      "/repo/star",
    );
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    await waitFor(() =>
      expect(begin).toHaveBeenCalledWith({
        kind: "clone",
        destination: "/repo/star",
        runnerId: TEST_RUNNER_ID,
        repository: { provider: "gitlab", url: sshUrl },
      }),
    );
    expect(chosenSearches(list)).toHaveLength(1);
  });

  test("reads GitHub before the user opens it, holds its rows, and keeps the list between openings", async () => {
    const repositories = Promise.withResolvers<Awaited<ReturnType<ListRepositories>>>();
    const list = mock<ListRepositories>(() => repositories.promise);
    const { rerenderOpen } = renderModal({
      client: { gitlabAccountsList: async () => [], listCloneRepositories: list },
    });
    const openClone = async () =>
      fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    const openGithub = () => fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    await openClone();
    await waitFor(() => expect(list.mock.calls).toEqual([[{ provider: "github" }]]));

    openGithub();
    const rows = screen.getByRole("listbox");
    expect(rows.querySelectorAll("[data-slot=skeleton]").length).toBeGreaterThan(0);
    expect(screen.queryByText("This account has no repositories.")).toBeNull();
    await act(async () =>
      repositories.resolve([{ name: "acme/web", url: "https://github.com/acme/web.git" }]),
    );
    await screen.findByRole("option", { name: "acme/web" });
    expect(screen.getByRole("listbox")).toBe(rows);
    expect(rows.querySelector("[data-slot=skeleton]")).toBeNull();

    rerenderOpen(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerenderOpen(true);
    await openClone();
    openGithub();
    screen.getByRole("option", { name: "acme/web" });
    expect(list).toHaveBeenCalledTimes(1);

    list.mockImplementation(async () => {
      throw new Error("GitHub did not answer.");
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh repositories" }));
    await screen.findByText("GitHub did not answer.");
    screen.getByRole("option", { name: "acme/web" });
  });

  test("keeps the GitLab account of the search in the workspace details", async () => {
    const [alice, bob] = [gitlabAccount("alice"), gitlabAccount("bob", 2)];
    const repository = {
      providerId: "gitlab" as const,
      instanceUrl: "https://gitlab.com",
      projectPath: "engineering/api",
    };
    const list = mock<ListRepositories>(async () => [apiEntry]);
    const setup = localOnlyProviderSetupClient();
    const select = mock(setup.workspaceProviderSetupSet);
    renderModal({
      client: {
        ...setup,
        gitlabAccountsList: async () => [alice, bob],
        gitlabConnectionStatus: async () => ({
          status: "ready",
          account: bob,
          projectId: 1,
          projectWebUrl: "https://gitlab.com/engineering/api",
        }),
        listCloneRepositories: list,
        filesystemResolvePath: async () => null,
        workspaceProviderSetupSet: select,
        workspaceProviderSetupDetect: async () => ({
          outcome: "detected",
          candidates: [
            {
              config: { id: "gitlab", enabled: true, autoDetected: true, repository },
              remoteNames: ["origin"],
            },
          ],
          gitlabOrigin: repository,
        }),
      },
    });
    await openGitlabSearch();
    const choice = await screen.findByRole("button", { name: "Account" });
    expect(chosenSearches(list)).toEqual([]);
    fireEvent.click(choice);
    fireEvent.click(await screen.findByRole("option", { name: /@bob/ }));
    fireEvent.click(await screen.findByRole("option", { name: "engineering/api" }));
    expect(chosenSearches(list)).toEqual([{ provider: "gitlab", accountId: bob.accountId }]);
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    await screen.findByText("Connected as @bob on gitlab.com");
    await waitFor(() =>
      expect(select.mock.lastCall?.[0].selection).toMatchObject({
        kind: "configured",
        config: { repository, settings: { accountId: bob.accountId } },
      }),
    );
  });

  test("never reuses the list or the repository of the previous GitLab account or token", async () => {
    const [alice, bob] = [gitlabAccount("alice"), gitlabAccount("bob", 2)];
    const entry = (name: string) => ({ name, url: `https://gitlab.com/${name}.git` });
    const names = new Map([
      [alice.accountId, "alice/app"],
      [bob.accountId, "bob/app"],
    ]);
    const renewed = Promise.withResolvers<[ReturnType<typeof entry>]>();
    let replaced = false;
    renderModal({
      client: {
        gitlabAccountsList: async () => [alice, bob],
        gitlabAccountAddToken: async () => {
          replaced = true;
          return bob;
        },
        listCloneRepositories: async (input) => {
          if (input.provider !== "gitlab") throw new Error("Unexpected provider");
          return replaced ? renewed.promise : [entry(names.get(input.accountId)!)];
        },
      },
    });
    const choose = async (name: RegExp) => {
      fireEvent.click(await screen.findByRole("button", { name: "Account" }));
      fireEvent.click(await screen.findByRole("option", { name }));
    };
    await openGitlabSearch();
    await choose(/@alice/);
    fireEvent.click(await screen.findByRole("option", { name: "alice/app" }));
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const clone = screen.getByRole<HTMLButtonElement>("button", { name: "Clone" });
    expect(clone.disabled).toBe(true);
    await choose(/@bob/);
    await screen.findByRole("option", { name: "bob/app" });
    expect(screen.queryByRole("option", { name: "alice/app" })).toBeNull();
    expect(clone.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Add GitLab account" }));
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "Add token" }));
    await screen.findByPlaceholderText("Search repositories");
    expect(screen.queryByRole("option", { name: "bob/app" })).toBeNull();
    await act(async () => renewed.resolve([entry("bob/new")]));
    await screen.findByRole("option", { name: "bob/new" });
  });

  test("searches at once with the sole usable GitLab account of a self-managed instance", async () => {
    const alice = { ...gitlabAccount("alice"), instanceUrl: "https://git.example.com" };
    const plain = { ...gitlabAccount("plain", 2), instanceUrl: "http://git.local" };
    const accounts = mock<HostClient["gitlabAccountsList"]>(async () => [alice, plain]);
    const list = mock<ListRepositories>(async () => [apiEntry]);
    renderModal({ client: { gitlabAccountsList: accounts, listCloneRepositories: list } });
    await openGitlabSearch();
    await screen.findByRole("option", { name: "engineering/api" });
    expect(accounts.mock.calls).toEqual([[{}]]);
    expect(chosenSearches(list)).toEqual([{ provider: "gitlab", accountId: alice.accountId }]);
    expect(screen.queryByLabelText("Instance URL")).toBeNull();
    const choice = screen.getByRole("button", { name: "Account" });
    expect(choice.textContent).toBe("@alice · git.example.com");
    fireEvent.click(choice);
    const http = await screen.findByRole("option", { name: "@plain · http://git.local" });
    expect(http.getAttribute("aria-disabled")).toBe("true");
  });

  test("sends an HTTP-only GitLab account to Paste URL without a new sign-in", async () => {
    const plain = { ...gitlabAccount("plain"), instanceUrl: "http://git.local" };
    const list = mock<ListRepositories>(async () => []);
    renderModal({
      client: { gitlabAccountsList: async () => [plain], listCloneRepositories: list },
    });
    await openGitlabSearch();
    await screen.findByText(/Choose Paste URL/);
    expect(screen.queryByRole("button", { name: "Sign in with GitLab" })).toBeNull();
    expect(chosenSearches(list)).toEqual([]);
  });

  test("retries a failed GitLab account read and does not ask for a new sign-in", async () => {
    let fail = true;
    renderModal({
      client: {
        gitlabAccountsList: async () => {
          if (fail) throw new Error("Account store locked");
          return [gitlabAccount("alice")];
        },
        listCloneRepositories: async () => [apiEntry],
      },
    });
    await openGitlabSearch();
    await screen.findByText(/Account store locked/);
    expect(screen.queryByRole("button", { name: "Sign in with GitLab" })).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("option", { name: "engineering/api" });
  });

  test("searches Azure DevOps only after the user allows a saved connection and reuses it", async () => {
    const azure = azureFixture();
    const setup = localOnlyProviderSetupClient();
    const repository = azureRepository("contoso", "api");
    const begin = mock(setup.workspaceProviderSetupBegin);
    const detect = mock<HostClient["workspaceProviderSetupDetect"]>(async () => ({
      outcome: "detected",
      candidates: [
        {
          config: { id: "azure_devops", enabled: true, autoDetected: true, repository },
          remoteNames: ["origin"],
        },
      ],
      gitlabOrigin: null,
    }));
    renderAzureModal(azure, {
      ...setup,
      workspaceProviderSetupBegin: begin,
      workspaceProviderSetupDetect: detect,
      workspaceProviderSetupStatus: async () => ({
        health: null,
        connection: { status: "connected", account: "alice@contoso.com" },
      }),
    });
    await openAzureSearch();
    const saved = await screen.findByRole("radio", { name: /contoso Connection of Shop/ });
    expect(screen.queryByRole("radio", { checked: true, name: /Connection of/ })).toBeNull();
    expect(screen.queryByRole("radio", { name: /Archive/ })).toBeNull();
    expect(azure.read).not.toHaveBeenCalled();
    fireEvent.click(saved);
    await screen.findByText("alice@contoso.com");
    expect(azure.read.mock.calls.map(([input]) => input.workspaceId)).toEqual(["shop"]);
    expect(azure.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Allow and search" }));
    fireEvent.click(await screen.findByRole("option", { name: "shop/api" }));
    expect(azure.open.mock.calls).toEqual([
      [
        {
          organization: "contoso",
          approved: true,
          source: { kind: "workspace", workspaceId: "shop" },
        },
      ],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    await screen.findByText("Connected as alice@contoso.com with Microsoft Entra.");
    expect(begin.mock.lastCall?.[0]).toMatchObject({ azureConnectionId: azure.ids[0] });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
    expect(azure.discard).not.toHaveBeenCalled();
  });

  test("drops the Azure DevOps connection and its repositories when the user changes it", async () => {
    const azure = azureFixture();
    const view = renderAzureModal(azure);
    await openAzureSearch();
    fireEvent.click(await screen.findByRole("radio", { name: /Connection of Shop/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Allow and search" }));
    await screen.findByRole("option", { name: "shop/api" });
    fireEvent.click(screen.getByRole("button", { name: "Change Azure DevOps connection" }));
    fireEvent.click(await screen.findByRole("radio", { name: /Connection of Labs/ }));
    await waitFor(() =>
      expect(azure.discard.mock.calls).toEqual([[{ connectionId: azure.ids[0]! }]]),
    );
    expect(screen.queryByRole("option", { name: "shop/api" })).toBeNull();
    const allow = await screen.findByRole("button", { name: "Allow and search" });
    expect(azure.open).toHaveBeenCalledTimes(1);
    fireEvent.click(allow);
    await screen.findByRole("option", { name: "labs/api" });
    expect(screen.queryByRole("option", { name: "shop/api" })).toBeNull();
    view.unmount();
    await waitFor(() =>
      expect(azure.discard.mock.lastCall).toEqual([{ connectionId: azure.ids[1]! }]),
    );
  });

  test("drops a refused Azure DevOps connection when the organization changes", async () => {
    const azure = azureFixture();
    const connectionId = crypto.randomUUID();
    azure.open.mockImplementation(async ({ organization }) => ({
      connectionId,
      organization,
      state: { status: "error", reason: "The token was refused." },
    }));
    renderAzureModal(azure, {}, []);
    await openAzureSearch();
    const organization = await screen.findByLabelText("Organization");
    expect(screen.queryByRole("radiogroup", { name: "Azure DevOps connection" })).toBeNull();
    fireEvent.change(organization, { target: { value: "fabrikam" } });
    fireEvent.change(screen.getByLabelText("Personal access token"), { target: { value: "pat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and validate PAT" }));
    await screen.findByText("The token was refused.");
    fireEvent.change(organization, { target: { value: "contoso" } });
    await waitFor(() => expect(azure.discard.mock.calls).toEqual([[{ connectionId }]]));
    expect(screen.queryByText("The token was refused.")).toBeNull();
    expect(chosenSearches(azure.list)).toEqual([]);
  });

  test("connects a new Azure DevOps organization with a token and keeps it after a failed clone", async () => {
    const azure = azureFixture();
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(async () => {
      throw new Error("The clone failed.");
    });
    const view = renderAzureModal(azure, {
      workspaceProviderSetupBegin: begin,
      filesystemResolvePath: async () => null,
    });
    await openAzureSearch();
    fireEvent.click(await screen.findByRole("radio", { name: /New connection/ }));
    const organization = screen.getByLabelText("Organization");
    fireEvent.change(organization, { target: { value: "https://dev.azure.com/fabrikam" } });
    screen.getByText(/Enter only the organization name/);
    expect(screen.queryByLabelText("Personal access token")).toBeNull();
    fireEvent.change(organization, { target: { value: "fabrikam" } });
    screen.getByText(/you allow OpenDucktor to search the repositories of fabrikam/);
    fireEvent.change(screen.getByLabelText("Personal access token"), { target: { value: "pat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and validate PAT" }));
    fireEvent.click(await screen.findByRole("option", { name: "fabrikam/api" }));
    expect(azure.open.mock.lastCall).toEqual([
      { organization: "fabrikam", approved: true, source: { kind: "pat", pat: "pat" } },
    ]);
    for (const attempt of [1, 2]) {
      fireEvent.click(screen.getByRole("button", { name: "Clone" }));
      await waitFor(() => expect(begin).toHaveBeenCalledTimes(attempt));
      await screen.findByText("The clone failed.");
      expect(begin.mock.lastCall?.[0]).toMatchObject({ azureConnectionId: azure.ids[0] });
    }
    expect(azure.discard).not.toHaveBeenCalled();
    view.unmount();
    await waitFor(() => expect(azure.discard).toHaveBeenCalledTimes(1));
  });

  test("drops a typed destination only when another repository is chosen", async () => {
    renderModal({
      client: {
        gitlabAccountsList: async () => [gitlabAccount("alice")],
        listCloneRepositories: async () => [
          { name: "acme/website", url: "https://gitlab.com/acme/website.git" },
          { name: "acme/api", url: "https://gitlab.com/acme/api.git" },
        ],
      },
    });
    const destination = () => screen.getByLabelText<HTMLInputElement>("New destination folder");
    const pick = async (name: string) =>
      fireEvent.click(await screen.findByRole("option", { name }));
    await openGitlabSearch();
    await pick("acme/website");
    fireEvent.change(destination(), { target: { value: "/work/site" } });
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await pick("acme/website");
    expect(destination().value).toBe("/work/site");
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await pick("acme/api");
    expect(destination().value).toBe("/repo/api");

    fireEvent.click(screen.getByRole("button", { name: "Paste URL" }));
    const url = screen.getByLabelText("Git URL");
    const type = (value: string) => fireEvent.change(url, { target: { value } });
    type("git@gitlab.com:acme/api.git");
    fireEvent.change(destination(), { target: { value: "/work/api" } });
    fireEvent.blur(url);
    type("git@gitlab.com:acme/a");
    type("git@gitlab.com:acme/admin");
    expect(destination().value).toBe("/work/api");
    fireEvent.blur(url);
    expect(destination().value).toBe("/repo/admin");
  });

  test("names the provider of a pasted URL from the saved accounts and never guesses", async () => {
    const alice = { ...gitlabAccount("alice"), instanceUrl: "https://git.example.com" };
    const accounts = mock<HostClient["gitlabAccountsList"]>(async () => [alice]);
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(async () => {
      throw new Error("Stop after the request.");
    });
    renderModal({
      client: {
        gitlabAccountsList: accounts,
        workspaceProviderSetupBegin: begin,
        filesystemResolvePath: async () => null,
      },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText("Git URL"), { target: { value } });
    const clone = screen.getByRole<HTMLButtonElement>("button", { name: "Clone" });
    const azure = "https://dev.azure.com/contoso/shop/_git/api";
    type(azure);
    fireEvent.click(clone);
    await screen.findByText("Stop after the request.");
    expect(begin.mock.lastCall?.[0]).toMatchObject({
      repository: { provider: "azure_devops", url: azure },
      azureConnectionId: undefined,
    });

    const known = "git@git.example.com:acme/app.git";
    type(known);
    await waitFor(() => expect(clone.disabled).toBe(false));
    expect(screen.queryByRole("button", { name: "Git provider" })).toBeNull();
    fireEvent.click(clone);
    await waitFor(() =>
      expect(begin.mock.lastCall?.[0]).toMatchObject({
        repository: { provider: "gitlab", url: known },
      }),
    );

    type("https://code.example.org/acme/app.git");
    const provider = screen.getByRole("button", { name: "Git provider" });
    expect(provider.textContent).toBe("Select");
    expect(clone.disabled).toBe(true);
    fireEvent.click(provider);
    fireEvent.click(await screen.findByRole("option", { name: "GitHub" }));
    expect(clone.disabled).toBe(false);
    type("https://code.example.net/acme/app.git");
    expect(clone.disabled).toBe(true);
    expect(accounts).toHaveBeenCalledTimes(1);
  });

  test("keeps the focus on the clone button through a failed clone", async () => {
    const reply = Promise.withResolvers<never>();
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(() => reply.promise);
    renderModal({
      client: { workspaceProviderSetupBegin: begin, filesystemResolvePath: async () => null },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    fireEvent.change(screen.getByLabelText("Git URL"), {
      target: { value: "https://github.com/acme/app.git" },
    });
    const clone = screen.getByRole<HTMLButtonElement>("button", { name: "Clone" });
    clone.focus();
    fireEvent.click(clone);
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    expect(clone.getAttribute("aria-disabled")).toBe("true");
    expect(clone.disabled).toBe(false);
    fireEvent.click(clone);
    await act(async () => reply.reject(new Error("The clone failed.")));
    await screen.findByText("The clone failed.");
    expect(document.activeElement).toBe(clone);
    expect(clone.disabled).toBe(false);
    expect(begin).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["token", null],
    ["oauth", null],
    // OpenDucktor renews an OAuth token itself, so a past expiry needs no new sign-in.
    ["oauth", "2020-01-01T00:00:00.000Z"],
  ] as const)(
    "offers only Retry when the search of a usable %s account fails (token expiry: %s)",
    async (authKind, tokenExpiresAt) => {
      renderModal({
        client: {
          gitlabAccountsList: async () => [{ ...gitlabAccount("alice"), authKind, tokenExpiresAt }],
          listCloneRepositories: async () => {
            throw new Error("GitLab did not answer.");
          },
        },
      });
      await openGitlabSearch();
      await screen.findByText("GitLab did not answer.");
      screen.getByRole("button", { name: "Retry" });
      expect(screen.queryByRole("button", { name: /Replace token|Sign in/ })).toBeNull();
    },
  );

  test("keeps the parent folder picker mounted while it closes", async () => {
    const restore = mockDialogExitMotion();
    try {
      renderModal();
      fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
      fireEvent.click(screen.getByRole("button", { name: "Browse parent folder" }));
      const picker = await screen.findByRole("dialog", { name: "Choose parent folder" });
      fireEvent.click(within(picker).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(picker.getAttribute("data-state")).toBe("closed"));
      expect(picker.isConnected).toBe(true);
      await waitFor(() => expect(picker.isConnected).toBe(false));
    } finally {
      restore();
    }
  });

  test("offers a new sign-in when GitLab no longer accepts the saved one", async () => {
    const alice = { ...gitlabAccount("alice"), authKind: "oauth" as const };
    renderModal({
      client: {
        gitlabAccountsList: async () => [alice],
        listCloneRepositories: async () => {
          throw refusedAccount("The saved sign-in is missing. Sign in to GitLab again as @alice.");
        },
      },
    });
    await openGitlabSearch();
    await screen.findByText(/saved sign-in is missing/);
    expect(screen.queryByRole("button", { name: "Replace token" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    await screen.findByRole("button", { name: "Sign in with GitLab" });
    screen.getByText("@alice · gitlab.com");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("button", { name: "Sign in again" });
  });

  test("replaces the expired token of the same GitLab account", async () => {
    const alice = {
      ...gitlabAccount("alice"),
      instanceUrl: "https://git.example.com",
      tokenExpiresAt: "2020-01-01T00:00:00.000Z",
    };
    let expired = true;
    const addToken = mock<HostClient["gitlabAccountAddToken"]>(async () => {
      expired = false;
      return alice;
    });
    renderModal({
      client: {
        gitlabAccountsList: async () => [expired ? alice : { ...alice, tokenExpiresAt: null }],
        gitlabAccountAddToken: addToken,
        listCloneRepositories: async () => {
          if (expired)
            throw refusedAccount("The GitLab token of @alice expired. Replace the token.");
          return [apiEntry];
        },
      },
    });
    await openGitlabSearch();
    await screen.findByText(/token of @alice expired/);
    screen.getByRole("button", { name: "Retry" });
    expect(screen.queryByLabelText(/access token/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Replace token" }));
    fireEvent.change(screen.getByLabelText("New access token"), { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    await screen.findByRole("option", { name: "engineering/api" });
    expect(addToken.mock.calls).toEqual([
      [
        {
          instanceUrl: "https://git.example.com",
          token: "new",
          replaceAccountId: alice.accountId,
        },
      ],
    ]);
  });

  test("connects a GitLab account in the search when none is saved for the instance", async () => {
    const saved: GitlabAccount[] = [];
    const list = mock<ListRepositories>(async () => [apiEntry]);
    const addToken = mock<HostClient["gitlabAccountAddToken"]>(async ({ instanceUrl }) => {
      const account = { ...gitlabAccount("alice"), instanceUrl };
      saved.push(account);
      return account;
    });
    renderModal({
      client: {
        gitlabAccountsList: async ({ instanceUrl }) =>
          saved.filter((account) => !instanceUrl || account.instanceUrl === instanceUrl),
        gitlabAccountAddToken: addToken,
        listCloneRepositories: list,
      },
    });
    await openGitlabSearch();
    await screen.findByRole("button", { name: "Sign in with GitLab" });
    const instance = screen.getByLabelText("Instance URL");
    fireEvent.change(instance, { target: { value: "http://git.example.com" } });
    screen.getByText(/Search needs HTTPS/);
    expect(screen.queryByLabelText("Access token")).toBeNull();
    fireEvent.change(instance, { target: { value: "git.example.com" } });
    fireEvent.change(await screen.findByLabelText("Access token"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Add token" }));
    await screen.findByRole("option", { name: "engineering/api" });
    expect(addToken.mock.calls).toEqual([
      [{ instanceUrl: "https://git.example.com", token: "secret" }],
    ]);
    expect(chosenSearches(list)).toEqual([{ provider: "gitlab", accountId: saved[0]!.accountId }]);
  });

  test("offers a second runner only after the new workspace is saved", async () => {
    const runners = testRunnersList();
    const other = {
      ...runners.runners[0]!,
      runnerId: crypto.randomUUID(),
      kind: "remote" as const,
      displayName: "Studio",
    };
    const close = mock();
    const create = mock(async (details: LocalWorkspaceDetails) => record(details));
    renderModal({
      state: workspaceState({}, create),
      runners: { ...runners, runners: [...runners.runners, other] },
      onOpenChange: close,
      client: {
        filesystemListDirectory: async () => ({
          currentPath: "/projects",
          homePath: "/projects",
          currentPathIsGitRepo: true,
          parentPath: "/",
          entries: [],
        }),
      },
    });
    await chooseRepository();
    fireEvent.click(screen.getByRole("switch", { name: "Link another runner after creation" }));
    fireEvent.click(await continueToModels());
    const link = await screen.findByRole("dialog", { name: "Link another runner" });
    expect(link.textContent).toContain("Studio");
    expect(create).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(within(link).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("links the next runner with the protocol of the first clone", async () => {
    const runners = testRunnersList();
    const other = {
      ...runners.runners[0]!,
      runnerId: crypto.randomUUID(),
      kind: "remote" as const,
      displayName: "Studio",
    };
    renderModal({
      state: workspaceState({}, async (details) => record(details)),
      runners: { ...runners, runners: [...runners.runners, other] },
      client: {
        filesystemResolvePath: async () => null,
        workspaceGetRepoConfig: async () =>
          effectiveRepoConfigFixture({
            git: {
              provider: {
                id: "github",
                enabled: true,
                repository: { host: "github.com", owner: "acme", name: "app" },
              },
            },
          }),
      },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    fireEvent.change(screen.getByLabelText("Git URL"), {
      target: { value: "git@github.com:acme/app.git" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Clone" }));
    fireEvent.click(
      await screen.findByRole("switch", { name: "Link another runner after creation" }),
    );
    fireEvent.click(await continueToModels());
    const link = within(await screen.findByRole("dialog", { name: "Link another runner" }));
    fireEvent.click(await link.findByRole("radio", { name: "Clone" }));
    expect((await link.findByRole("radio", { name: "SSH" })).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(link.getByText("git@github.com:acme/app.git")).toBeTruthy();
  });

  test("requires a credential-free URL and checks the runner destination again after an interrupted clone", async () => {
    let folder: string | null = null;
    let owner: WorkspaceRecord | null = null;
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(async (source) => {
      if (source.kind === "clone") folder = source.destination;
      throw new Error("Connection interrupted. Inspect the new folder.");
    });
    renderModal({
      client: {
        workspaceProviderSetupBegin: begin,
        filesystemResolvePath: async (runnerId, path) =>
          runnerId === TEST_RUNNER_ID && path === folder ? path : null,
        workspaceResolvePath: async ({ runnerId, repoPath }) =>
          owner && runnerId === TEST_RUNNER_ID && repoPath === folder
            ? { kind: "open", workspace: owner }
            : { kind: "new" },
        workspaceCatalogGet: async () => ({
          catalogRevision: 1,
          openWorkspaces: [],
          closedWorkspaces: [],
          incompleteRemovals: [],
        }),
      },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    fireEvent.change(screen.getByLabelText("New destination folder"), {
      target: { value: "/work/project" },
    });
    const url = screen.getByLabelText("Git URL");
    fireEvent.change(url, { target: { value: "https://name:secret@example.com/org/project.git" } });
    const clone = screen.getByRole("button", { name: "Clone" });
    expect(clone.hasAttribute("disabled")).toBe(true);
    fireEvent.change(url, { target: { value: "git@github.com:org/project.git" } });
    expect(screen.getByLabelText<HTMLInputElement>("New destination folder").value).toBe(
      "/work/project",
    );
    expect(clone.hasAttribute("disabled")).toBe(false);
    fireEvent.click(clone);
    await screen.findByText(/Connection interrupted/);
    expect(begin).toHaveBeenCalledWith({
      kind: "clone",
      destination: "/work/project",
      runnerId: TEST_RUNNER_ID,
      repository: { provider: "github", url: "git@github.com:org/project.git" },
    });
    fireEvent.click(clone);
    await screen.findByText(/\/work\/project already exists/);
    owner = record({ workspaceId: "project", workspaceName: "Project", repoPath: "/work/project" });
    fireEvent.click(clone);
    await screen.findByText(/destination belongs to an existing workspace/);
    fireEvent.change(screen.getByLabelText("New destination folder"), {
      target: { value: "/work/another-project" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(begin).toHaveBeenCalledTimes(1);
  });

  test("keeps the clone input of an offline runner and copies no path to another runner", async () => {
    const base = testRunnersList();
    const local = base.runners[0]!;
    const studio = {
      ...local,
      runnerId: crypto.randomUUID(),
      kind: "remote" as const,
      displayName: "Studio",
    };
    const list = { ...base, runners: [local, studio] };
    const begin = mock<HostClient["workspaceProviderSetupBegin"]>(async () => {
      throw new Error("The link ended during the clone.");
    });
    const listed = mock<HostClient["filesystemListDirectory"]>(async (input) => {
      const homePath = input?.runnerId === studio.runnerId ? "/studio" : "/local";
      return {
        currentPath: input?.path ?? homePath,
        homePath,
        currentPathIsGitRepo: false,
        parentPath: "/",
        entries: [],
      };
    });
    const { connection } = renderModal({
      runners: list,
      client: {
        workspaceProviderSetupBegin: begin,
        filesystemResolvePath: async () => null,
        filesystemListDirectory: listed,
      },
    });
    const setStudio = (status: "online" | "offline", revision: number) =>
      act(async () => {
        connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, {
          ...list,
          revision: base.revision + revision,
          runners: [local, { ...studio, status }],
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const pick = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Runner" }));
      fireEvent.click(await screen.findByRole("option", { name }));
      await screen.findByLabelText("Git URL");
    };
    const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
    fireEvent.change(await screen.findByLabelText("Open path"), { target: { value: "/work" } });
    fireEvent.click(screen.getByRole("button", { name: "Load path" }));
    await waitFor(() =>
      expect(listed.mock.lastCall?.[0]).toMatchObject({ runnerId: TEST_RUNNER_ID, path: "/work" }),
    );
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    await pick("Studio Online");
    fireEvent.change(screen.getByLabelText("Git URL"), {
      target: { value: "https://github.com/acme/atlas.git" },
    });
    await waitFor(() => expect(input("New destination folder")).toBe("/studio/atlas"));
    const studioPaths = listed.mock.calls.flatMap(([request]) =>
      request?.runnerId === studio.runnerId ? [request.path] : [],
    );
    expect(new Set(studioPaths)).toEqual(new Set([undefined]));
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    await screen.findByText("The link ended during the clone.");

    await setStudio("offline", 1);
    screen.getByText(/Reconnect Studio/);
    screen.getByText("The link ended during the clone.");
    expect(input("Git URL")).toBe("https://github.com/acme/atlas.git");
    expect(input("New destination folder")).toBe("/studio/atlas");
    const clone = screen.getByRole<HTMLButtonElement>("button", { name: "Clone" });
    expect(clone.disabled).toBe(true);
    await setStudio("online", 2);
    expect(clone.disabled).toBe(false);
    expect(begin).toHaveBeenCalledTimes(1);

    await pick("This computer Online");
    expect(input("Git URL")).toBe("");
    expect(input("New destination folder")).toBe("");
  });

  test("keeps the workspace details and blocks the next step while its runner is offline", async () => {
    const { connection } = renderModal();
    await chooseRepository();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "Atlas" } });
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
    await waitFor(() => expect(next.disabled).toBe(false));
    const base = testRunnersList();
    await act(async () => {
      connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, {
        ...base,
        revision: base.revision + 1,
        runners: base.runners.map((row) => ({ ...row, status: "offline" as const })),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    screen.getByText(/Reconnect This computer/);
    expect(next.disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Workspace name").value).toBe("Atlas");
  });

  test("offers cancellation during sign-in startup and keeps cleanup failures open", async () => {
    const startup =
      Promise.withResolvers<Awaited<ReturnType<HostClient["workspaceProviderSetupSignIn"]>>>();
    const providerSetup = localOnlyProviderSetupClient();
    const originalDiscard = providerSetup.workspaceProviderSetupDiscard;
    let ownedId: string | undefined;
    let failCleanup = true;
    const cleanup = mock(async (ref: { setupId: string }) => {
      if (ref.setupId !== ownedId) return originalDiscard(ref);
      if (failCleanup) throw new Error("Sign-in cleanup unavailable");
      return originalDiscard(ref);
    });
    const onOpenChange = mock((_open: boolean) => {});
    const commit = mock(async () => {
      throw new Error("No workspace should be created");
    });
    const view = renderModal({
      state: workspaceState({ commitWorkspaceProviderSetup: commit }),
      onOpenChange,
      client: {
        ...providerSetup,
        workspaceProviderSetupSignIn: (ref) => {
          ownedId = ref.setupId;
          return startup.promise;
        },
        workspaceProviderSetupDiscard: cleanup,
      },
    });
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
      fireEvent.click(await screen.findByRole("radio", { name: "Azure DevOps" }));
      for (const [label, value] of [
        ["Organization", "org"],
        ["Project", "project"],
        ["Repository", "repo"],
      ] as const) {
        const input = await screen.findByLabelText<HTMLInputElement>(label);
        await waitFor(() => expect(input.disabled).toBe(false));
        fireEvent.change(input, { target: { value } });
      }
      const signIn = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Sign in with Microsoft",
      });
      await waitFor(() => expect(signIn.disabled).toBe(false));
      fireEvent.click(signIn);
      const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back" });
      await waitFor(() => expect(back.disabled).toBe(false));
      const close = within(
        screen.getByRole("group", { name: "Repository actions" }),
      ).getByRole<HTMLButtonElement>("button", { name: "Close" });
      expect(close.disabled).toBe(false);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(
        true,
      );
      fireEvent.click(close);
      await screen.findByText(/Cancel provider setup failed: Sign-in cleanup unavailable/);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByLabelText<HTMLInputElement>("Organization").value).toBe("org");
      failCleanup = false;
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      await screen.findByRole("radio", { name: "Existing folder" });
      expect(commit).not.toHaveBeenCalled();
      expect(cleanup).toHaveBeenCalledTimes(2);
    } finally {
      failCleanup = false;
      await act(async () => startup.reject(new Error("Sign-in was cancelled")));
      view.unmount();
    }
    // The full setup flow, from folder choice to two cancel attempts, takes more than 1 s when
    // other test runs load the CPU.
  }, 3000);
  test("starts on the folder browser and prefills the clone destination from its home", async () => {
    renderModal();

    expect(await screen.findByRole("dialog", { name: "New workspace" })).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Clone" }));
    fireEvent.change(screen.getByLabelText("Git URL"), {
      target: { value: "git@github.com:org/project.git" },
    });
    expect(screen.getByLabelText<HTMLInputElement>("New destination folder").value).toBe(
      "/repo/project",
    );
  });

  test.each(["add", "closed row", "closed folder"] as const)(
    "keeps the dirty draft when %s fails",
    async (path) => {
      const action = Promise.withResolvers<void>();
      const createWorkspace = mock(async (input: LocalWorkspaceDetails) => {
        await action.promise;
        return record(input);
      });
      const reopenWorkspace = mock(() => action.promise);
      const closed = closedRecord({
        workspaceId: "closed",
        workspaceName: "Closed",
        repoPath: "/repo",
      });
      renderGuardedModal(
        workspaceState(
          {
            reopenWorkspace,
            closedWorkspaces: path === "add" ? [] : [closed],
            resolveWorkspacePath: async () =>
              path === "closed folder" ? { kind: "closed", workspace: closed } : { kind: "new" },
          },
          createWorkspace,
        ),
      );

      fireEvent.click(screen.getByText("Edit draft"));
      if (path === "closed row") {
        fireEvent.click(screen.getByRole("button", { name: "Reopen Closed" }));
      } else {
        if (path === "closed folder") {
          fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
        }
        fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
        if (path === "add") {
          await screen.findByLabelText("Workspace name");
          fireEvent.click(await continueToModels());
        }
      }
      await waitFor(() => expect(screen.getByTestId("pending-discard").textContent).toBe("true"));
      fireEvent.click(screen.getByText("Discard draft"));
      await waitFor(() =>
        expect(path === "add" ? createWorkspace : reopenWorkspace).toHaveBeenCalledTimes(1),
      );
      if (path === "add") {
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "Close" }).disabled).toBe(
          true,
        );
      }
      expect(screen.getByTestId("draft").textContent).toBe("draft.ts");
      await act(async () => action.reject(new Error("Workspace failed")));
      expect(await screen.findByText("Workspace failed")).toBeTruthy();
      expect(screen.getByTestId("draft").textContent).toBe("draft.ts");
    },
  );

  test("starts a fresh draft when reopened", async () => {
    const view = renderModal();
    await chooseRepository();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "Edited" } });
    view.rerenderOpen(false);
    view.rerenderOpen(true);
    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    expect(screen.queryByLabelText("Workspace name")).toBeNull();
  });

  test("saves the new workspace after provider, information, and model setup", async () => {
    const createWorkspace = mock(async (input: LocalWorkspaceDetails) => record(input));
    const onOpenChange = mock((_open: boolean) => {});
    const closed = closedRecord();
    renderModal({
      state: workspaceState({ closedWorkspaces: [closed] }, createWorkspace),
      onOpenChange,
    });
    expect(screen.getByRole("dialog", { name: "Open a workspace" })).toBeTruthy();
    expect(screen.getByText("Closed workspaces")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reopen Old" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
    await chooseRepository();
    expect(screen.queryByText("Closed workspaces")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen Old" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace ID").value).toBe("repo");
    fireEvent.change(screen.getByLabelText("Workspace name"), {
      target: { value: "Demo checkout" },
    });
    await continueToModels();
    const dialog = screen.getByRole("dialog", { name: "New workspace" });
    const field = screen.getByRole("group", { name: "Default model" });
    const body = Array.from(dialog.children).find((child) => child.contains(field));
    expect(body?.classList.contains("overflow-y-auto")).toBe(true);

    const footer = within(screen.getByRole("group", { name: "Repository actions" }));
    const close = footer.getByRole("button", { name: "Close" });
    const submit = footer.getByRole("button", { name: "Create workspace" });
    expect(close.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(createWorkspace).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(submit));
    expect(createWorkspace.mock.calls).toEqual([
      [
        {
          defaultTargetBranch: { branch: "main" },
          workspaceId: "demo-checkout",
          workspaceName: "Demo checkout",
          repoPath: "/repo",
        },
      ],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  test("reads the models during the details, so the models step opens with its default model", async () => {
    const models = Promise.withResolvers<ReturnType<typeof createRuntimeCatalogFixture>>();
    const preview = mock<HostClient["agentRuntimePreviewModels"]>(() => models.promise);
    renderModal({
      client: { agentRuntimePreviewModels: preview },
      runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR],
    });
    await chooseRepository();
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0]?.[0]).toMatchObject({ runtimeKind: "claude", repoPath: "/repo" });

    // A user who is faster than the read does not see an empty choice.
    await continueToModels();
    const field = within(screen.getByRole("group", { name: "Default model" }));
    field.getByRole("status", { name: "Loading the model" });
    await act(async () =>
      models.resolve(
        createRuntimeCatalogFixture({
          models: {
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
            defaultModelsByProvider: {},
          },
        }),
      ),
    );
    await field.findByRole("button", { name: /Opus 5.5/ });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await continueToModels();
    within(screen.getByRole("group", { name: "Default model" })).getByRole("button", {
      name: /Opus 5.5/,
    });
    expect(preview).toHaveBeenCalledTimes(1);
  });

  test("reserves workspace IDs used by closed and incomplete-removal workspaces", async () => {
    const closed = closedRecord({
      workspaceId: "repo",
      workspaceName: "Closed",
      repoPath: "/closed",
    });
    const removing = closedRecord({
      workspaceId: "repo-2",
      workspaceName: "Removing",
      repoPath: "/removing",
    });
    renderModal({
      state: workspaceState({
        closedWorkspaces: [closed],
        incompleteRemovals: [
          {
            workspace: removing,
            record: { phase: "attachments", removeTaskWorktrees: false },
          },
        ],
      }),
      initialView: "add",
    });
    await chooseRepository();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace ID").value).toBe("repo-3");
  });

  test("starts on the requested screen when closed workspaces exist", async () => {
    const closed = closedRecord();
    const view = renderModal({
      state: workspaceState({ closedWorkspaces: [closed] }),
      initialView: "add",
    });

    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reopen Old" })).toBeNull();
    view.unmount();

    renderModal({ state: workspaceState({ closedWorkspaces: [closed] }), initialView: "reopen" });
    expect(await screen.findByRole("button", { name: "Reopen Old" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use this folder" })).toBeNull();
  });

  test("reopens a closed workspace from its row after the preview decision", async () => {
    const closed = closedRecord({ repoPath: "/repo" });
    const reopenWorkspace = mock<WorkspaceStateContextValue["reopenWorkspace"]>(async () => {});
    const onOpenChange = mock((_open: boolean) => {});
    const transitions: Array<{ apply: () => Promise<boolean>; cancel: () => void }> = [];
    renderModal({
      state: workspaceState({ closedWorkspaces: [closed], reopenWorkspace }),
      onOpenChange,
      requestTransition: (apply, cancel) => {
        transitions.push({ apply, cancel: cancel ?? (() => {}) });
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Reopen Old" }));
    expect(transitions).toHaveLength(1);
    expect(reopenWorkspace).not.toHaveBeenCalled();
    await act(async () => transitions[0]?.cancel());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "Reopen Old" }));
    expect(transitions).toHaveLength(2);
    await act(async () => {
      await transitions[1]?.apply();
    });
    expect(reopenWorkspace.mock.calls).toEqual([
      [{ workspaceId: "old", runnerId: TEST_RUNNER_ID }],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  test.each([
    ["offline", testWorkspaceRecordCheckouts("/repo"), { runnerId: TEST_RUNNER_ID }],
    ["missing", [], {}],
  ])("reopens a closed workspace when its runner is %s", async (_, checkouts, runner) => {
    const closed = { ...closedRecord(), checkouts };
    const reopenWorkspace = mock<WorkspaceStateContextValue["reopenWorkspace"]>(async () => {});
    const runners = testRunnersList();
    renderModal({
      state: workspaceState({ closedWorkspaces: [closed], reopenWorkspace }),
      runners: {
        ...runners,
        runners: runners.runners.map((row) => ({ ...row, status: "offline" as const })),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reopen Old" }));
    await waitFor(() =>
      expect(reopenWorkspace.mock.calls).toEqual([[{ workspaceId: "old", ...runner }]]),
    );
  });

  test("keeps closed workspaces on the entry screen while a folder can still reopen one", async () => {
    const closed = closedRecord({ repoPath: "/repo" });
    const reopenWorkspace = mock(async () => {});
    const onOpenChange = mock((_open: boolean) => {});
    renderModal({
      state: workspaceState({
        closedWorkspaces: [closed],
        resolveWorkspacePath: async () => ({ kind: "closed", workspace: closed }),
        reopenWorkspace,
      }),
      onOpenChange,
    });
    expect(screen.getByText("Closed workspaces")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
    await waitFor(() =>
      expect(reopenWorkspace).toHaveBeenCalledWith({
        workspaceId: "old",
        runnerId: TEST_RUNNER_ID,
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("keeps the picker open when workspace removal is incomplete", async () => {
    const closed = closedRecord({ repoPath: "/repo" });
    renderModal({
      state: workspaceState({
        resolveWorkspacePath: async () => ({
          kind: "removing",
          removal: {
            workspace: closed,
            record: {
              phase: "attachments",
              removeTaskWorktrees: true,
              pendingWorktreePath: null,
            },
          },
        }),
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
    expect(await screen.findByText(/Workspace removal is incomplete/)).toBeTruthy();
  });
});
