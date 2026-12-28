import {
  testRunnersList,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { DEFAULT_AGENT_RUNTIMES, type WorkspaceRecord } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  useWorkspacePreviewTransitionGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "@/components/layout/workspace-preview-transition-guard";
import { DirtyFileTabs } from "@/test-utils/dirty-file-tabs";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  type LocalWorkspaceDetails,
  localOnlyProviderSetupClient,
  localOnlyWorkspaceDetails,
} from "@/test-utils/workspace-provider-setup-fixture";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { OpenRepositoryModal, type OpenRepositoryModalView } from "./open-repository-modal";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";

const allowTransition = (apply: () => Promise<boolean>): void => {
  void apply();
};

const views = new Set<ReturnType<typeof render>>();
afterEach(() => {
  for (const view of views) view.unmount();
  views.clear();
});

const record = (input: Omit<LocalWorkspaceDetails, "defaultTargetBranch">): WorkspaceRecord => ({
  workspaceId: input.workspaceId,
  workspaceName: input.workspaceName,
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkouts: testWorkspaceRecordCheckouts(input.repoPath),
});

/** The setup commit creates the workspace with `createWorkspace`. */
const workspaceState = (
  overrides: Partial<WorkspaceStateContextValue> = {},
  createWorkspace = async (details: LocalWorkspaceDetails) => record(details),
): WorkspaceStateContextValue => ({
  isSwitchingWorkspace: false,
  workspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
  activeWorkspace: null,
  branches: [],
  activeBranch: null,
  isLoadingBranches: false,
  isSwitchingBranch: false,
  branchSyncDegraded: false,
  commitWorkspaceProviderSetup: async (input) => ({
    workspace: await createWorkspace(localOnlyWorkspaceDetails(input)),
    registrationSaved: true,
    settingsSaved: true,
    credentialsSaved: true,
    phase: "complete",
    error: null,
  }),
  selectWorkspace: async () => {},
  closeWorkspace: async () => {},
  removeWorkspace: async () => {},
  reopenWorkspace: async () => {},
  resolveWorkspacePath: async () => ({ kind: "new" }),
  reorderWorkspaces: async () => {},
  refreshBranches: async () => {},
  switchBranch: async () => {},
  loadRepoSettings: async () => {
    throw new Error("Not used");
  },
  detectGithubRepository: async () => null,
  previewSettingsSnapshotRuntime: async () => ({ impact: null }),
  saveSettingsSnapshot: async () => ({
    type: "saved" as const,
    shared: "saved" as const,
    preferences: "saved" as const,
    workspaces: [],
    runtimeApplications: [],
    refreshError: null,
  }),
  saveAgentModelFavorites: async () => [],
  ...overrides,
});

const runtimeDefinitionsValue = {
  runtimeDefinitions: [],
  availableRuntimeDefinitions: [],
  agentRuntimes: DEFAULT_AGENT_RUNTIMES,
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  refreshRuntimeDefinitions: async () => [],
  isLoadingRuntimeSettings: false,
  runtimeSettingsError: null,
  hasRuntimeSettingsSnapshot: true,
  refreshRuntimeSettings: async () => {},
  loadRepoRuntimeCatalog: async () => ({}),
  loadRepoRuntimeFileSearch: async () => [],
};

const createModalConnection = (client: Partial<HostClient> = {}) => {
  const connection = createTestClientConnection({
    client: { ...localOnlyProviderSetupClient(), ...client },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  // The folder picker lists the folders of the embedded runner.
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, testRunnersList());
  connection.queryClient.setQueryData(filesystemQueryKeys.directory(TEST_RUNNER_ID), {
    currentPath: "/repo",
    currentPathIsGitRepo: true,
    parentPath: "/",
    homePath: "/repo",
    entries: [],
  });
  connection.queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture(),
  );
  return connection;
};

const renderModal = ({
  state = workspaceState(),
  onOpenChange = () => {},
  requestTransition = allowTransition,
  canClose = true,
  open = true,
  initialView,
  client,
}: {
  state?: WorkspaceStateContextValue;
  onOpenChange?: (open: boolean) => void;
  requestTransition?: Parameters<typeof OpenRepositoryModal>[0]["requestTransition"];
  canClose?: boolean;
  open?: boolean;
  initialView?: OpenRepositoryModalView;
  client?: Partial<HostClient>;
} = {}) => {
  const connection = createModalConnection(client);
  const runtimeStatus = createHostRuntimeStatusContextValue();
  const tree = (isOpen: boolean) => (
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsValue}>
        <HostRuntimeStatusContext value={runtimeStatus}>
          <WorkspaceStateContext.Provider value={state}>
            <OpenRepositoryModal
              open={isOpen}
              canClose={canClose}
              initialView={initialView}
              onOpenChange={onOpenChange}
              requestTransition={requestTransition}
            />
          </WorkspaceStateContext.Provider>
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext.Provider>
    </ClientConnectionProvider>
  );
  const view = render(tree(open));
  views.add(view);
  return { ...view, rerenderOpen: (nextOpen: boolean) => view.rerender(tree(nextOpen)) };
};

function GuardedModal() {
  const { run } = useWorkspacePreviewTransitionGuard();
  return <OpenRepositoryModal open canClose onOpenChange={() => {}} requestTransition={run} />;
}

const renderGuardedModal = (state: WorkspaceStateContextValue) => {
  const connection = createModalConnection();
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <RuntimeDefinitionsContext.Provider value={runtimeDefinitionsValue}>
        <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
          <WorkspaceStateContext.Provider value={state}>
            <WorkspacePreviewTransitionGuardProvider>
              <GuardedModal />
              <DirtyFileTabs rootPath="/repo" />
            </WorkspacePreviewTransitionGuardProvider>
          </WorkspaceStateContext.Provider>
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext.Provider>
    </ClientConnectionProvider>,
  );
  views.add(view);
  return view;
};

const chooseRepository = async () => {
  if (screen.queryByRole("heading", { name: "Open a new workspace" })) {
    fireEvent.click(screen.getByRole("button", { name: "Choose repository folder" }));
  }
  fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
  fireEvent.click(await screen.findByRole("button", { name: "Skip Git provider setup" }));
  await screen.findByLabelText("Workspace name");
};

describe("OpenRepositoryModal", () => {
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
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clone a repository" }));
    fireEvent.change(screen.getByLabelText("New destination folder"), {
      target: { value: "/work/project" },
    });
    const url = screen.getByLabelText("Git URL");
    fireEvent.change(url, { target: { value: "https://name:secret@example.com/org/project.git" } });
    const clone = screen.getByRole("button", { name: "Clone on This computer" });
    expect(clone.hasAttribute("disabled")).toBe(true);
    fireEvent.change(url, { target: { value: "git@github.com:org/project.git" } });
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
    expect(begin).toHaveBeenCalledTimes(1);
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
      const cancel = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Cancel provider setup",
      });
      const close = within(
        screen.getByRole("group", { name: "Repository actions" }),
      ).getByRole<HTMLButtonElement>("button", { name: "Close" });
      expect(cancel.disabled).toBe(false);
      expect(close.disabled).toBe(false);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Skip Git provider setup" }).disabled,
      ).toBe(true);
      fireEvent.click(close);
      await screen.findByText(/Cancel provider setup failed: Sign-in cleanup unavailable/);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByLabelText<HTMLInputElement>("Organization").value).toBe("org");
      failCleanup = false;
      fireEvent.click(screen.getByRole("button", { name: "Cancel provider setup" }));
      await screen.findByRole("heading", { name: "Choose a repository" });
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
  test("opens the folder picker directly when no workspaces are closed", async () => {
    renderModal();

    expect(await screen.findByRole("dialog", { name: "Open repository" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Open a new workspace" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Reopen a workspace" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("heading", { name: "Choose a repository" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to workspaces" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose repository folder" }));
    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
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
      const closed = {
        ...record({ workspaceId: "closed", workspaceName: "Closed", repoPath: "/repo" }),
        isActive: false,
      };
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
        fireEvent.click(screen.getByRole("button", { name: /Closed.*\/repo/ }));
      } else {
        if (path === "closed folder") {
          fireEvent.click(screen.getByRole("button", { name: "Choose repository folder" }));
        }
        fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
        if (path === "add") {
          fireEvent.click(await screen.findByRole("button", { name: "Skip Git provider setup" }));
          await screen.findByLabelText("Workspace name");
          fireEvent.click(screen.getByRole("button", { name: "Continue to models" }));
          fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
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
    const closed = {
      ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/old" }),
      isActive: false,
    };
    renderModal({
      state: workspaceState({ closedWorkspaces: [closed] }, createWorkspace),
      onOpenChange,
    });
    expect(screen.getByText("Open a new workspace")).toBeTruthy();
    expect(screen.getByText("Reopen a workspace")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Old.*\/old/ })).toBeTruthy();
    await chooseRepository();
    expect(screen.queryByText("Reopen a workspace")).toBeNull();
    expect(screen.queryByRole("button", { name: /Old.*\/old/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace ID").value).toBe("repo");
    fireEvent.change(screen.getByLabelText("Workspace name"), {
      target: { value: "Demo checkout" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue to models" }));
    expect(
      screen.getByText("Choose defaults for this workspace. You can leave every choice blank."),
    ).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Open a repository" });
    const roleDefaults = screen.getByText("Role defaults");
    const body = Array.from(dialog.children).find((child) => child.contains(roleDefaults));
    expect(body?.classList.contains("overflow-y-auto")).toBe(true);

    const footer = within(screen.getByRole("group", { name: "Repository actions" }));
    const close = footer.getByRole("button", { name: "Close" });
    const submit = footer.getByRole("button", { name: "Open repository" });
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

  test("reserves workspace IDs used by closed and incomplete-removal workspaces", async () => {
    const closed = {
      ...record({ workspaceId: "repo", workspaceName: "Closed", repoPath: "/closed" }),
      isActive: false,
    };
    const removing = {
      ...record({ workspaceId: "repo-2", workspaceName: "Removing", repoPath: "/removing" }),
      isActive: false,
    };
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
    });
    await chooseRepository();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace ID").value).toBe("repo-3");
  });

  test("starts on the requested screen when closed workspaces exist", async () => {
    const closed = {
      ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/old" }),
      isActive: false,
    };
    const view = renderModal({
      state: workspaceState({ closedWorkspaces: [closed] }),
      initialView: "add",
    });

    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Old.*\/old/ })).toBeNull();
    view.unmount();

    renderModal({ state: workspaceState({ closedWorkspaces: [closed] }), initialView: "reopen" });
    expect(await screen.findByRole("button", { name: /Old.*\/old/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use this folder" })).toBeNull();
  });

  test("reopens a closed workspace from its row after the preview decision", async () => {
    const closed = {
      ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/repo" }),
      isActive: false,
    };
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

    fireEvent.click(screen.getByRole("button", { name: /Old.*\/repo/ }));
    expect(transitions).toHaveLength(1);
    expect(reopenWorkspace).not.toHaveBeenCalled();
    await act(async () => transitions[0]?.cancel());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: /Old.*\/repo/ }));
    expect(transitions).toHaveLength(2);
    await act(async () => {
      await transitions[1]?.apply();
    });
    expect(reopenWorkspace.mock.calls).toEqual([
      [{ workspaceId: "old", runnerId: TEST_RUNNER_ID }],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  test("keeps closed workspaces on the entry screen while a folder can still reopen one", async () => {
    const closed = {
      ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/repo" }),
      isActive: false,
    };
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
    expect(screen.getByText("Reopen a workspace")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Choose repository folder" }));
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
    const closed = {
      ...record({ workspaceId: "old", workspaceName: "Old", repoPath: "/repo" }),
      isActive: false,
    };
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
