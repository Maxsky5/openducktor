import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act, type PropsWithChildren, useEffect, useSyncExternalStore, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  useWorkspacePreviewTransitionGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "@/components/layout/workspace-preview-transition-guard";
import { WorkspaceBranchStateContext } from "@/state/app-state-contexts";
import type { WorkspaceBranchStateContextValue } from "@/types/state-slices";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { RepositoryBranchSwitcher } from "./repository-branch-switcher";
import {
  seedTestRunner,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const actualBranchSelectorModule = await import("@/components/features/repository/branch-selector");
let branchSelectorSpy: { mockRestore(): void };

let branchSyncDegraded = false;
let isSwitchingBranch = false;
let activeBranchName = "main";
let latestOnValueChange: ((value: string) => void) | undefined;
const branchStateListeners = new Set<() => void>();

const switchBranch = mock(async (_branchName: string, _onSwitched?: () => void) => {});

type BranchState = WorkspaceBranchStateContextValue;

let branchState: BranchState;

const resetBranchState = (): void => {
  branchState = {
    activeWorkspace: {
      workspaceId: "workspace-repo",
      workspaceName: "Repo",
      abbreviation: null,
      tileColor: null,
      isActive: true,
      checkouts: testWorkspaceRecordCheckouts("/repo"),
    },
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
    isSwitchingBranch,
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

const reactActEnvironment: typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
} = globalThis;
reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const BranchStateProvider = ({ children }: PropsWithChildren) => {
  const [connection] = useState(() => {
    const next = createTestClientConnection();
    seedTestRunner(next.queryClient);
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
        placeholder?: string;
        onValueChange?: (value: string) => void;
      }) => {
        latestOnValueChange = onValueChange;
        return (
          <div
            data-branch-value={value}
            data-disabled={disabled ? "true" : "false"}
            data-placeholder={placeholder}
          />
        );
      },
    );
  });

  beforeEach(() => {
    branchSyncDegraded = false;
    isSwitchingBranch = false;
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

    await act(async () => {
      rendered.unmount();
    });
  });

  test("disables the selector and shows loading on an uncached first load", async () => {
    resetBranchState();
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

    await act(async () => {
      rendered.unmount();
    });
  });

  test("disables the selector when the repository has no branches", async () => {
    resetBranchState();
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

    await act(async () => {
      rendered.unmount();
    });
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
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher layout="inline" />
      </BranchStateProvider>,
    );
    try {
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
      await waitFor(() =>
        expect(switchBranch).toHaveBeenCalledWith("release", expect.any(Function)),
      );
      expect(screen.queryByRole("option", { name: /release/ })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Current branch: main. Switch repository branch." })
          .textContent,
      ).toBe("main");
    } finally {
      rendered.unmount();
    }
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
    try {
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
    } finally {
      rendered.unmount();
    }
  });

  test("disables the inline branch chip and names the placeholder while branches load", async () => {
    branchSelectorSpy.mockRestore();
    updateBranchState({ branches: [], activeBranch: null, isLoadingBranches: true });
    const rendered = render(
      <BranchStateProvider>
        <RepositoryBranchSwitcher layout="inline" />
      </BranchStateProvider>,
    );
    try {
      const chip = screen.getByRole("button", {
        name: "Current branch: Loading branches.... Switch repository branch.",
      });
      expect(chip.textContent).toBe("Loading branches...");
      expect(chip.hasAttribute("disabled")).toBe(true);
      fireEvent.click(chip);
      expect(screen.queryByRole("dialog", { name: "Repository branch" })).toBeNull();
    } finally {
      rendered.unmount();
    }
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
    rendered.unmount();
  });

  test("waits for the preview guard before switching branches", async () => {
    let applySwitch: (() => void | Promise<void | boolean>) | null = null;
    let switchOptions: Parameters<ReturnType<typeof useWorkspacePreviewTransitionGuard>["run"]>[2];
    const rendered = render(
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
    rendered.unmount();
  });

  test("tells the preview guard whether checkout switched the branch", async () => {
    let applySwitch: (() => void | Promise<void | boolean>) | null = null;
    const rendered = render(
      <BranchStateProvider>
        <HoldBranchSwitch onRequest={(apply) => (applySwitch = apply)} />
        <RepositoryBranchSwitcher />
      </BranchStateProvider>,
    );
    try {
      switchBranch.mockImplementationOnce(async () => {});
      await act(async () => latestOnValueChange?.("feature"));
      await act(async () => expect(await applySwitch?.()).toBe(false));

      switchBranch.mockImplementationOnce(async (_branchName, onSwitched) => onSwitched?.());
      await act(async () => latestOnValueChange?.("feature"));
      await act(async () => expect(await applySwitch?.()).toBe(true));
    } finally {
      rendered.unmount();
    }
  });

  test("clears pending branch state after a successful switch completes", async () => {
    const deferred = Promise.withResolvers<void>();
    switchBranch.mockImplementation(() => deferred.promise);
    resetBranchState();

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
      isSwitchingBranch = true;
      updateBranchState({ isSwitchingBranch: true });
    });

    expect(rendered.container.innerHTML).toContain('data-branch-value="feature/desloppify"');

    await act(async () => {
      activeBranchName = "feature/desloppify";
      isSwitchingBranch = false;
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
      isSwitchingBranch = true;
      updateBranchState({
        activeBranch: {
          name: activeBranchName,
          detached: false,
        },
        isSwitchingBranch: true,
      });
    });

    expect(rendered.container.innerHTML).toContain('data-branch-value="release"');

    await act(async () => {
      rendered.unmount();
    });
  });

  test("keeps the active repository pending branch when an inactive switch completes", async () => {
    const repoASwitch = Promise.withResolvers<void>();
    const repoBSwitch = Promise.withResolvers<void>();
    switchBranch.mockImplementation((branchName: string) =>
      branchName === "feature/repo-a" ? repoASwitch.promise : repoBSwitch.promise,
    );
    resetBranchState();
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
          activeWorkspace: {
            workspaceId: "workspace-repo-b",
            workspaceName: "Repo B",
            abbreviation: null,
            tileColor: null,
            isActive: true,
            checkouts: testWorkspaceRecordCheckouts("/repo-b"),
          },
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
        rendered.unmount();
      });
    }
  });

  test("restores the active branch after a switch fails", async () => {
    const deferred = Promise.withResolvers<void>();
    switchBranch.mockImplementationOnce(() => deferred.promise);
    resetBranchState();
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

    await act(async () => {
      rendered.unmount();
    });
  });
});
