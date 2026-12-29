import { describe, expect, test } from "bun:test";
import type { GitProviderConfig, RunnerWorkspaceRef } from "@openducktor/contracts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { useRepoSettingsOperations } from "@/state/operations/workspace/use-repo-settings-operations";
import { QueryProvider } from "@/test-utils/query-provider";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  createWorkspaceRecordFixture,
  createRepoSettingsConfigFixture,
} from "@/test-utils/shared-test-fixtures";
import { useSettingsModalRepositoryActions } from "./use-settings-modal-repository-actions";

const checkout = { workspaceId: "repo-a", runnerId: crypto.randomUUID() };
const repository = { host: "github.com", owner: "duck", name: "repo" };

const detect = async (
  selectedWorkspace: RunnerWorkspaceRef | null,
  provider?: GitProviderConfig,
) => {
  const connection = createTestClientConnection({
    client: {
      workspaceDetectGithubRepository: async ({ workspaceId, targetRunnerId }) => {
        if (!selectedWorkspace) throw new Error("No checkout selected.");
        return workspaceId === checkout.workspaceId && targetRunnerId === checkout.runnerId
          ? repository
          : null;
      },
    },
  });
  const activeWorkspace = createWorkspaceRecordFixture({ workspaceId: "repo-b" });
  const initial = createRepoSettingsConfigFixture("repo-a", "/repo-a", provider);
  initial.checkouts.push({ runnerId: checkout.runnerId, checkout: { repoPath: "/remote" } });
  const view = renderHook(
    () => {
      const [config, updateSelectedRepoConfig] = useState(initial);
      const { detectGithubRepository } = useRepoSettingsOperations({
        applyWorkspaceRecords: () => {},
      });
      const { detectSelectedRepoGithubRepository } = useSettingsModalRepositoryActions({
        selectedWorkspace,
        detectGithubRepository,
        updateSelectedRepoConfig,
      });
      return { config, detectSelectedRepoGithubRepository };
    },
    {
      wrapper: ({ children }) => (
        <QueryProvider connection={connection}>
          <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
            {children}
          </ActiveWorkspaceContext>
        </QueryProvider>
      ),
    },
  );
  const unmount = restoreAfterTestBody(view.unmount);
  try {
    const detected = await act(() => view.result.current.detectSelectedRepoGithubRepository());
    return { detected, provider: view.result.current.config.git.provider };
  } finally {
    unmount();
    await connection.dispose();
  }
};

describe("useSettingsModalRepositoryActions", () => {
  test("skips detection without a selected checkout", async () => {
    expect(await detect(null)).toEqual({ detected: null, provider: undefined });
  });

  test("uses the selected checkout even when another workspace is active and keeps GitHub disabled", async () => {
    const result = await detect(checkout, {
      id: "github",
      enabled: false,
      autoDetected: false,
      repository: { host: "github.com", owner: "existing", name: "repo" },
    });

    expect(result).toEqual({
      detected: repository,
      provider: { id: "github", enabled: false, autoDetected: true, repository },
    });
  });

  test("enables GitHub when the repository has no provider yet", async () => {
    expect((await detect(checkout)).provider).toEqual({
      id: "github",
      enabled: true,
      autoDetected: true,
      repository,
    });
  });

  test("does not replace a configured non-GitHub provider", async () => {
    const gitlab = {
      id: "gitlab",
      enabled: true,
      autoDetected: false,
      repository: {
        providerId: "gitlab",
        instanceUrl: "https://gitlab.com",
        projectPath: "duck/repo",
      },
    } as const;

    expect(await detect(checkout, gitlab)).toEqual({ detected: repository, provider: gitlab });
  });
});
