import { expect, mock, test } from "bun:test";
import type { HostClient } from "@openducktor/host-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { RunnerFolders } from "./settings-runner-folders";

function setup() {
  const checkout = {
    ...testWorkspaceRecordCheckout("/src/atlas"),
    runnerId: crypto.randomUUID(),
    defaultWorktreeBasePath: "/worktrees",
    configuredWorktreeBasePath: "/custom",
  };
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const connection = createTestClientConnection({
    client: { workspaceSaveSettingsSnapshot: save },
  });
  const list = testRunnersList();
  list.runners.push({
    ...list.runners[0]!,
    runnerId: checkout.runnerId,
    kind: "remote",
    displayName: "Laptop",
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  for (const path of [checkout.repoPath, "/src/new", "/custom", undefined]) {
    connection.queryClient.setQueryData(filesystemQueryKeys.directory(checkout.runnerId, path), {
      currentPath: path ?? "/home",
      currentPathIsGitRepo: path?.startsWith("/src/") ?? false,
      parentPath: "/",
      homePath: "/home",
      entries: [],
    });
  }
  const view = render(
    <QueryProvider connection={connection}>
      <RunnerFolders checkout={checkout} workspaceId="atlas" runnerName="Laptop" disabled={false} />
    </QueryProvider>,
  );
  return {
    checkout,
    save,
    dispose: async () => {
      view.unmount();
      await connection.dispose();
    },
  };
}

test("changing a folder confirms the trust reset and targets the original path on the chosen computer", async () => {
  const { checkout, save, dispose } = setup();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Change repository folder" }));
    expect(await screen.findByText(/Laptop clears its trust/)).toBeDefined();
    fireEvent.change(screen.getByLabelText("Open path"), { target: { value: "/src/new" } });
    fireEvent.click(await screen.findByRole("button", { name: "Load path" }));
    await screen.findByText("/src/new");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Change repository folder" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        {
          workspaces: {
            atlas: {
              checkout: {
                runnerId: checkout.runnerId,
                expectedRepoPath: checkout.repoPath,
                repoPath: "/src/new",
              },
            },
          },
        },
        undefined,
        checkout.runnerId,
      ),
    );
  } finally {
    await dispose();
  }
});

test("clearing a custom worktree folder restores the default only on this computer", async () => {
  const { checkout, save, dispose } = setup();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Change worktree folder" }));
    const input = screen.getByLabelText<HTMLInputElement>("Worktree folder");
    expect(input.value).toBe("/custom");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Browse" }));
    expect(await screen.findByText("/home")).toBeDefined();
    fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(input.value).toBe("/home"));
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save folder" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        {
          workspaces: {
            atlas: {
              checkout: {
                runnerId: checkout.runnerId,
                expectedRepoPath: checkout.repoPath,
                worktreeBasePath: { type: "clear" },
              },
            },
          },
        },
        undefined,
        checkout.runnerId,
      ),
    );
  } finally {
    await dispose();
  }
});
