import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  act,
  type PropsWithChildren,
  type ReactNode,
  useEffect,
  useSyncExternalStore,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  useWorkspacePreviewTransitionGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "@/components/layout/workspace-preview-transition-guard";
import { WorkspaceBranchStateContext } from "@/state/app-state-contexts";
import type { WorkspaceBranchStateContextValue } from "@/types/state-slices";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { RepositoryBranchSwitcher } from "./repository-branch-switcher";
import { type BranchUpdateOutcome, type RunnersListResult } from "@openducktor/contracts";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runner-keys";
import type { HostClient } from "@openducktor/host-client";
import {
  testRunnersList,
  testTwoRunnerWorkspace,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const actualBranchSelectorModule = await import("@/components/features/repository/branch-selector");
let branchSelectorSpy: { mockRestore(): void };

let branchSyncDegraded = false;
let activeBranchName = "main";
let latestOnValueChange: ((value: string) => void) | undefined;
const branchStateListeners = new Set<() => void>();

const switchBranch = mock(async (_branchName: string, _onSwitched?: () => void) => {});

type BranchState = WorkspaceBranchStateContextValue;

let branchState: BranchState;

const resetBranchState = (): void => {
  branchState = {
    activeWorkspace: createWorkspaceRecordFixture({
      workspaceId: "workspace-repo",
      workspaceName: "Repo",
    }),
    branches: [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
    ],
    activeBranch: {
      name: activeBranchName,
      detached: false,
    },
    isLoadingBranches: false,
    isSwitchingBranch: false,
    branchSyncDegraded,
    switchBranch,
  };
};

const updateBranchState = (nextState: Partial<BranchState>): void => {
  branchState = {
    ...branchState,
    ...nextState,
  };

  for (const listener of branchStateListeners) {
    listener();
  }
};

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const BranchStateProvider = ({
  children,
  client,
  runners = testRunnersList(),
}: PropsWithChildren<{ client?: Partial<HostClient>; runners?: RunnersListResult }>) => {
  const [connection] = useState(() => {
    const next = createTestClientConnection(client ? { client } : {});
    next.queryClient.setQueryData(runnerQueryKeys.list, runners);
    return next;
  });
  const currentBranchState = useSyncExternalStore(
    (listener) => {
      branchStateListeners.add(listener);
      return () => branchStateListeners.delete(listener);
    },
    () => branchState,
    () => branchState,
  );

  return (
    <ClientConnectionProvider connection={connection}>
      <WorkspacePreviewTransitionGuardProvider>
        <WorkspaceBranchStateContext.Provider value={currentBranchState}>
          {children}
        </WorkspaceBranchStateContext.Provider>
      </WorkspacePreviewTransitionGuardProvider>
    </ClientConnectionProvider>
  );
};

function DenyBranchSwitch() {
  const { register } = useWorkspacePreviewTransitionGuard();
  useEffect(() => register((_apply, cancel) => cancel?.()), [register]);
  return null;
}

function HoldBranchSwitch({
  onRequest,
}: {
  onRequest: (
    apply: () => void | Promise<void | boolean>,
    options: Parameters<ReturnType<typeof useWorkspacePreviewTransitionGuard>["run"]>[2],
  ) => void;
}) {
  const { register } = useWorkspacePreviewTransitionGuard();
  useEffect(
    () => register((apply, _cancel, options) => onRequest(apply, options)),
    [onRequest, register],
  );
  return null;
}

const renderRepositoryBranchSwitcherMarkup = (): string =>
  renderToStaticMarkup(
    <BranchStateProvider>
      <RepositoryBranchSwitcher />
    </BranchStateProvider>,
  );

/** Null is the first update, which still runs. */
const branchUpdateClient = (result: BranchUpdateOutcome | null): Partial<HostClient> => ({
  branchAutoUpdateStatusGet: async ({ workspaceId }) => ({
    workspaceId,
    checkouts: [
      {
        runnerId: TEST_RUNNER_ID,
        result: result && { ...result, checkedAt: "2027-01-01T10:00:00.000Z" },
      },
    ],
  }),
});

const NOT_UPDATED: BranchUpdateOutcome = {
  outcome: "not_updated",
  branch: "main",
  message: "The checkout has local changes. Commit or discard them.",
};

describe("RepositoryBranchSwitcher", () => {
  beforeEach(() => {
    branchSelectorSpy = spyOn(actualBranchSelectorModule, "BranchSelector").mockImplementation(
      ({
        value,
        disabled,
        placeholder,
        onValueChange,
      }: {
        value: string;
        disabled?: boolean;
        placeholder?: ReactNode;
        onValueChange?: (value: string) => void;
      }) => {
        latestOnValueChange = onValueChange;
        return (
          <div
            data-branch-value={value}
            data-disabled={disabled ? "true" : "false"}
            data-placeholder={String(placeholder)}
          />
        );
      },
    );
  });

  beforeEach(() => {
    branchSyncDegraded = false;
    activeBranchName = "main";
    latestOnValueChange = undefined;
    branchStateListeners.clear();
    switchBranch.mockReset();
    switchBranch.mockImplementation(async () => {});
    resetBranchState();
  });

  afterEach(() => {
    branchSelectorSpy.mockRestore();
  });

  test("shows degraded sync status when branch probe failures are active", async () => {
    branchSyncDegraded = true;
    resetBranchState();
    const html = renderRepositoryBranchSwitcherMarkup();

    expect(html).toContain("Branch sync degraded. Auto-refresh may be stale.");
  });

  test("hides degraded sync status when branch probe health is restored", async () => {
    const html = renderRepositoryBranchSwitcherMarkup();

    expect(html).not.toContain("Branch sync degraded. Auto-refresh may be stale.");
  });

  test("keeps the selector enabled while the cached repository branch changes", async () => {
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );
    const expectStableBranchSelector = (branchName: string): void => {
      const selector = rendered.container.querySelector(`[data-branch-value="${branchName}"]`);
      expect(selector?.getAttribute("data-disabled")).toBe("false");
    };

    expectStableBranchSelector("main");

    await act(async () => {
      updateBranchState({
        branches: [
          {
            name: "develop",
            isCurrent: true,
            isRemote: false,
          },
        ],
        activeBranch: {
          name: "develop",
          detached: false,
        },
      });
    });

    expectStableBranchSelector("develop");
  });

  test("disables the selector and shows loading on an uncached first load", async () => {
    updateBranchState({
      branches: [],
      activeBranch: null,
      isLoadingBranches: true,
    });
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    const selector = rendered.container.querySelector('[data-disabled="true"]');
    expect(selector?.getAttribute("data-placeholder")).toBe("Loading branches...");
  });

  test("disables the selector when the repository has no branches", async () => {
    updateBranchState({
      branches: [],
      activeBranch: null,
      isLoadingBranches: false,
    });
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    const selector = rendered.container.querySelector('[data-disabled="true"]');
    expect(selector?.getAttribute("data-placeholder")).toBe("Select branch...");
  });

  test("uses the active branch name on the first render", async () => {
    activeBranchName = "feature/desloppify";
    resetBranchState();
    const html = renderRepositoryBranchSwitcherMarkup();

    expect(html).toContain('data-branch-value="feature/desloppify"');
  });

  test("opens checkout choices with one click on the inline branch chip", async () => {
    branchSelectorSpy.mockRestore();
    updateBranchState({
      branches: [
        { name: "main", isCurrent: true, isRemote: false },
        { name: "release", isCurrent: false, isRemote: false },
      ],
    });
    render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher layout="inline" />
      </BranchStateProvider>,
    );
    const chip = screen.getByRole("button", {
      name: "Current branch: main. Switch repository branch.",
    });
    expect(chip).toBe(screen.getByTestId("repository-branch-switcher-trigger"));
    expect(chip.textContent).toBe("main");
    expect(chip.getAttribute("title")).toBe("Current branch: main. Switch repository branch.");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("button")).toEqual([chip]);

    fireEvent.click(chip);
    expect(screen.getByRole("dialog", { name: "Repository branch" })).toBeTruthy();
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(await screen.findByRole("option", { name: /release/ }));
    await waitFor(() => expect(switchBranch).toHaveBeenCalledWith("release", expect.any(Function)));
    expect(screen.queryByRole("option", { name: /release/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Current branch: main. Switch repository branch." })
        .textContent,
    ).toBe("main");
  });

  test("closes the branch picker when the session view hides and keeps it closed on return", async () => {
    branchSelectorSpy.mockRestore();
    updateBranchState({
      branches: [
        { name: "main", isCurrent: true, isRemote: false },
        { name: "release", isCurrent: false, isRemote: false },
      ],
    });
    const renderSwitch = (isShown: boolean) => (
      <BranchStateProvider>
        <SessionViewShownContext value={isShown}>
          <RepositoryBranchSwitcher layout="inline" />
        </SessionViewShownContext>
      </BranchStateProvider>
    );
    const rendered = render(renderSwitch(true));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Current branch: main. Switch repository branch.",
      }),
    );
    expect(screen.getByRole("dialog", { name: "Repository branch" })).toBeTruthy();

    rendered.rerender(renderSwitch(false));
    expect(screen.queryByRole("dialog", { name: "Repository branch" })).toBeNull();

    rendered.rerender(renderSwitch(true));
    expect(screen.queryByRole("dialog", { name: "Repository branch" })).toBeNull();
  });

  test("disables the inline branch chip and names the placeholder while branches load", async () => {
    branchSelectorSpy.mockRestore();
    updateBranchState({ branches: [], activeBranch: null, isLoadingBranches: true });
    render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher layout="inline" />
      </BranchStateProvider>,
    );
    const chip = screen.getByRole("button", {
      name: "Current branch: Loading branches.... Switch repository branch.",
    });
    expect(chip.textContent).toBe("Loading branches...");
    expect(chip.hasAttribute("disabled")).toBe(true);
    fireEvent.click(chip);
    expect(screen.queryByRole("dialog", { name: "Repository branch" })).toBeNull();
  });

  test.each<[string, string, BranchUpdateOutcome]>([
    ["Not updated", "main was not updated automatically", NOT_UPDATED],
    ["Failed", "main could not be updated", { ...NOT_UPDATED, outcome: "failed" }],
  ])("marks a branch whose automatic update is %s and shows why", async (state, title, result) => {
    render(
      <BranchStateProvider client={branchUpdateClient(result)}>
        <RepositoryBranchSwitcher layout="inline" />
      </BranchStateProvider>,
    );
    const mark = await screen.findByRole("button", {
      name: `Automatic branch update: ${state}. Show details.`,
    });
    await act(async () => {
      fireEvent.click(mark);
    });
    const details = screen.getByRole("dialog", { name: "Automatic branch update" });
    expect(details.textContent).toContain(title);
    expect(details.textContent).toContain(NOT_UPDATED.message);
  });

  test.each<[string, Partial<HostClient>]>([
    ["current", branchUpdateClient({ outcome: "up_to_date", branch: "main" })],
    ["updated", branchUpdateClient({ outcome: "updated", branch: "main", commitOid: "abc" })],
    ["in its first update", branchUpdateClient(null)],
  ])("shows no mark for a branch that is %s", async (_name, client) => {
    const readStatus = mock(client.branchAutoUpdateStatusGet!);
    render(
      <BranchStateProvider client={{ branchAutoUpdateStatusGet: readStatus }}>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );
    await waitFor(() => expect(readStatus).toHaveBeenCalled());
    await act(flush);
    expect(screen.queryByRole("button", { name: /Automatic branch update/ })).toBeNull();
  });

  test("follows the runner of the shown session, not the one that the workspace selects", async () => {
    const { list, remote, checkouts } = testTwoRunnerWorkspace();
    updateBranchState({
      activeWorkspace: { ...branchState.activeWorkspace!, checkouts },
      activeBranch: { name: "local-branch", detached: false },
    });
    const onStudio = { runnerId: remote.runnerId, workspaceId: "workspace-repo" };
    const client = branchUpdateClient(NOT_UPDATED);
    const gitSwitchBranch = mock(async () => ({ name: "release", detached: false }));
    const switcher = (runnerId?: string) => (
      <BranchStateProvider
        runners={list}
        client={{
          ...client,
          branchAutoUpdateStatusGet: async ({ workspaceId }) => {
            const { checkouts: results } = await client.branchAutoUpdateStatusGet!({ workspaceId });
            return {
              workspaceId,
              checkouts: results.map((row) => ({ ...row, runnerId: remote.runnerId })),
            };
          },
          gitGetBranches: async () => [
            { name: "studio-branch", isCurrent: true, isRemote: false },
            { name: "release", isCurrent: false, isRemote: false },
          ],
          gitGetCurrentBranch: async () => ({ name: "studio-branch", detached: false }),
          gitSwitchBranch,
        }}
      >
        <RepositoryBranchSwitcher layout="inline" runnerId={runnerId} />
      </BranchStateProvider>
    );
    const mark = { name: /Automatic branch update: Not updated/ };
    const view = render(switcher(remote.runnerId));
    await screen.findByRole("button", mark);
    await waitFor(() =>
      expect(view.container.innerHTML).toContain('data-branch-value="studio-branch"'),
    );

    await act(async () => latestOnValueChange?.("release"));
    await waitFor(() =>
      expect(gitSwitchBranch).toHaveBeenCalledWith(expect.objectContaining(onStudio), "release"),
    );
    expect(switchBranch).not.toHaveBeenCalled();

    // The workspace still selects the local runner, whose checkout has no result to warn about.
    view.rerender(switcher(TEST_RUNNER_ID));
    expect(view.container.innerHTML).toContain('data-branch-value="local-branch"');
    expect(screen.queryByRole("button", mark)).toBeNull();
  });

  test("keeps the current branch when the preview guard cancels", async () => {
    const rendered = render(
      <BranchStateProvider>
        <DenyBranchSwitch />
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    await act(async () => latestOnValueChange?.("feature"));

    expect(switchBranch).not.toHaveBeenCalled();
    expect(rendered.container.innerHTML).toContain('data-branch-value="main"');
  });

  test("waits for the preview guard before switching branches", async () => {
    let applySwitch: (() => void | Promise<void | boolean>) | null = null;
    let switchOptions: Parameters<ReturnType<typeof useWorkspacePreviewTransitionGuard>["run"]>[2];
    render(
      <BranchStateProvider>
        <HoldBranchSwitch
          onRequest={(apply, options) => {
            applySwitch = apply;
            switchOptions = options;
          }}
        />
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    await act(async () => latestOnValueChange?.("feature"));
    expect(switchBranch).not.toHaveBeenCalled();
    expect(applySwitch).not.toBeNull();
    expect(switchOptions).toEqual({ waitForSuccess: true, kind: "root_branch_switch" });
    await act(async () => applySwitch?.());
    expect(switchBranch).toHaveBeenCalledWith("feature", expect.any(Function));
  });

  test("tells the preview guard whether checkout switched the branch", async () => {
    let applySwitch: (() => void | Promise<void | boolean>) | null = null;
    render(
      <BranchStateProvider>
        <HoldBranchSwitch onRequest={(apply) => (applySwitch = apply)} />
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );
    switchBranch.mockImplementationOnce(async () => {});
    await act(async () => latestOnValueChange?.("feature"));
    await act(async () => expect(await applySwitch?.()).toBe(false));

    switchBranch.mockImplementationOnce(async (_branchName, onSwitched) => onSwitched?.());
    await act(async () => latestOnValueChange?.("feature"));
    await act(async () => expect(await applySwitch?.()).toBe(true));
  });

  test("clears pending branch state after a successful switch completes", async () => {
    const deferred = Promise.withResolvers<void>();
    switchBranch.mockImplementation(() => deferred.promise);

    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    expect(latestOnValueChange).toBeDefined();

    await act(async () => {
      latestOnValueChange?.("feature/desloppify");
    });

    await act(async () => {
      updateBranchState({ isSwitchingBranch: true });
    });

    expect(rendered.container.innerHTML).toContain('data-branch-value="feature/desloppify"');

    await act(async () => {
      activeBranchName = "feature/desloppify";
      updateBranchState({
        activeBranch: {
          name: activeBranchName,
          detached: false,
        },
        isSwitchingBranch: false,
      });
      deferred.resolve();
      await flush();
    });

    await act(async () => {
      activeBranchName = "release";
      updateBranchState({
        activeBranch: {
          name: activeBranchName,
          detached: false,
        },
        isSwitchingBranch: true,
      });
    });

    expect(rendered.container.innerHTML).toContain('data-branch-value="release"');
  });

  test("keeps the active repository pending branch when an inactive switch completes", async () => {
    const repoASwitch = Promise.withResolvers<void>();
    const repoBSwitch = Promise.withResolvers<void>();
    switchBranch.mockImplementation((branchName: string) =>
      branchName === "feature/repo-a" ? repoASwitch.promise : repoBSwitch.promise,
    );
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    try {
      await act(async () => {
        latestOnValueChange?.("feature/repo-a");
        updateBranchState({ isSwitchingBranch: true });
      });
      expect(
        rendered.container.querySelector('[data-branch-value="feature/repo-a"]'),
      ).not.toBeNull();

      await act(async () => {
        updateBranchState({
          activeWorkspace: createWorkspaceRecordFixture({
            workspaceId: "workspace-repo-b",
            workspaceName: "Repo B",
            checkouts: testWorkspaceRecordCheckouts("/repo-b"),
          }),
          branches: [
            { name: "release", isCurrent: true, isRemote: false },
            { name: "feature/repo-b", isCurrent: false, isRemote: false },
          ],
          activeBranch: { name: "release", detached: false },
          isSwitchingBranch: false,
        });
      });
      await act(async () => {
        latestOnValueChange?.("feature/repo-b");
        updateBranchState({ isSwitchingBranch: true });
      });
      expect(
        rendered.container.querySelector('[data-branch-value="feature/repo-b"]'),
      ).not.toBeNull();

      await act(async () => {
        repoASwitch.resolve();
        await flush();
      });

      expect(
        rendered.container.querySelector('[data-branch-value="feature/repo-b"]'),
      ).not.toBeNull();
    } finally {
      repoASwitch.resolve();
      repoBSwitch.resolve();
      await act(async () => {
        await flush();
      });
    }
  });

  test("restores the active branch after a switch fails", async () => {
    const deferred = Promise.withResolvers<void>();
    switchBranch.mockImplementationOnce(() => deferred.promise);
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );

    await act(async () => {
      latestOnValueChange?.("feature/desloppify");
      updateBranchState({ isSwitchingBranch: true });
    });
    expect(
      rendered.container.querySelector('[data-branch-value="feature/desloppify"]'),
    ).not.toBeNull();

    await act(async () => {
      deferred.reject(new Error("checkout failed"));
      updateBranchState({ isSwitchingBranch: false });
      await flush();
    });
    expect(rendered.container.querySelector('[data-branch-value="main"]')).not.toBeNull();
  });
});
