import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "../test-support/runner-fixture";
import "../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import type { GitCheck, PathCheck, TaskStoreCheck } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren, type ReactElement } from "react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createTaskStoreCheckFixture } from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import type { ActiveWorkspace } from "../types/session-slices";
import { useDiagnosticsChecks } from "./use-diagnostics-checks";

const WORKSPACE: ActiveWorkspace = {
  workspaceId: "repo-a",
  workspaceName: "Repo A",
  checkouts: testWorkspaceRecordCheckouts("/repo-a"),
};

const GIT: GitCheck = {
  ok: true,
  executablePath: "/bin/git",
  version: "git version 2.50.1",
  error: null,
};

type HostCalls = {
  path: boolean[];
  git: number;
  /** The runner of each PATH and Git check. */
  runners: string[];
  taskStore: import("@openducktor/contracts").WorkspaceRef[];
  runtime: number;
};

const setup = (activeWorkspace: ActiveWorkspace | null, client: Partial<HostClient> = {}) => {
  const calls: HostCalls = { path: [], git: 0, runners: [], taskStore: [], runtime: 0 };
  const connection = createTestClientConnection({
    client: {
      pathCheck: async (runnerId: string, force = false): Promise<PathCheck> => {
        calls.runners.push(runnerId);
        calls.path.push(force);
        return { ok: true, error: null };
      },
      gitCheck: async (runnerId: string): Promise<GitCheck> => {
        calls.runners.push(runnerId);
        calls.git += 1;
        return GIT;
      },
      taskStoreCheck: async (
        scope: import("@openducktor/contracts").WorkspaceRef,
      ): Promise<TaskStoreCheck> => {
        calls.taskStore.push(scope);
        return createTaskStoreCheckFixture();
      },
      ...client,
    },
  });
  const wrapper = ({ children }: PropsWithChildren): ReactElement =>
    createElement(ClientConnectionProvider, { connection }, children);
  const refreshHostRuntimeStatus = async (): Promise<void> => {
    calls.runtime += 1;
  };
  return {
    calls,
    render: () => renderChecks(activeWorkspace, refreshHostRuntimeStatus, wrapper),
  };
};

const renderChecks = (
  activeWorkspace: ActiveWorkspace | null,
  refreshHostRuntimeStatus: () => Promise<void>,
  wrapper: (props: PropsWithChildren) => ReactElement,
) =>
  renderHook(
    () =>
      useDiagnosticsChecks({ runnerId: TEST_RUNNER_ID, activeWorkspace, refreshHostRuntimeStatus }),
    {
      wrapper,
    },
  );

describe("useDiagnosticsChecks", () => {
  test("reads PATH, Git, and the task store of the workspace from the host", async () => {
    const { calls, render } = setup(WORKSPACE);
    const { result } = render();

    await waitFor(() => {
      expect(result.current.taskStoreCheck.data).not.toBeNull();
    });
    await waitFor(() => {
      expect(result.current.gitCheck.data).toEqual(GIT);
    });
    expect(result.current.pathCheck).toMatchObject({
      data: { ok: true, error: null },
      error: null,
      failureKind: null,
    });
    expect(result.current.pathCheck.observedAt).not.toBeNull();
    expect(result.current.checksWorkspaceId).toBe("repo-a");
    expect(calls.path).toEqual([false]);
    expect(calls.runners).toEqual([TEST_RUNNER_ID, TEST_RUNNER_ID]);
    expect(calls.taskStore).toEqual([{ workspaceId: "repo-a" }]);
  });

  test("without a workspace, the task store is not read", async () => {
    const { calls, render } = setup(null);
    const { result } = render();

    await waitFor(() => {
      expect(result.current.gitCheck.data).toEqual(GIT);
    });
    expect(result.current.checksWorkspaceId).toBeNull();
    expect(result.current.taskStoreCheck).toEqual({
      data: null,
      error: null,
      failureKind: null,
      observedAt: null,
    });
    expect(calls.taskStore).toEqual([]);
  });

  test("a failed read reports its message as an error", async () => {
    const { render } = setup(null, {
      gitCheck: async () => {
        throw new Error("Git did not answer.");
      },
    });
    const { result } = render();

    await waitFor(() => {
      expect(result.current.gitCheck.error).toBe("Git did not answer.");
    });
    expect(result.current.gitCheck).toMatchObject({
      data: null,
      failureKind: "error",
      observedAt: null,
    });
  });

  test("refresh reads the runtime status and every check again", async () => {
    const { calls, render } = setup(WORKSPACE);
    const { result } = render();
    await waitFor(() => {
      expect(result.current.taskStoreCheck.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.refreshChecks();
    });

    expect(calls.runtime).toBe(1);
    expect(calls.path).toEqual([false, true]);
    expect(calls.git).toBe(2);
    expect(calls.taskStore).toEqual([{ workspaceId: "repo-a" }, { workspaceId: "repo-a" }]);
    expect(result.current.isRefreshingChecks).toBe(false);
  });
});
