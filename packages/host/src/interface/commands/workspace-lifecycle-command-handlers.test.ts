import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import type { WorkspaceCatalog } from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceLifecycleService } from "../../application/workspaces/workspace-lifecycle-service";
import { createWorkspaceSettingsServiceTestDouble } from "../../test-support/service-test-doubles";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { createWorkspaceLifecycleCommandHandlers } from "./workspace-lifecycle-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const catalog: WorkspaceCatalog = {
  catalogRevision: 0,
  openWorkspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
};

const createRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createWorkspaceLifecycleCommandHandlers", () => {
  test("routes catalog and resolve-path reads through the settings service", async () => {
    const resolvedPaths: string[] = [];
    const settingsService = createWorkspaceSettingsServiceTestDouble({
      getWorkspaceCatalog: () => Effect.succeed(catalog),
      resolveWorkspacePath: (repoPath) => {
        resolvedPaths.push(repoPath);
        return Effect.succeed({ kind: "new" });
      },
    });
    const lifecycleService: Pick<
      WorkspaceLifecycleService,
      "closeWorkspace" | "reopenWorkspace" | "removeWorkspace"
    > = {
      closeWorkspace: () => Effect.succeed(catalog),
      reopenWorkspace: () => Effect.succeed(catalog),
      removeWorkspace: () => Effect.succeed({ catalog, result: { removedWorktrees: [] } }),
    };
    const router = createRouter({
      handlers: createWorkspaceLifecycleCommandHandlers(settingsService, lifecycleService),
    });

    await expect(invokeHostCommand(router, "workspace_catalog_get")).resolves.toEqual(catalog);
    await expect(
      invokeHostCommand(router, "workspace_resolve_path", {
        runnerId: TEST_RUNNER_ID,
        repoPath: "/repo",
      }),
    ).resolves.toEqual({
      kind: "new",
    });
    expect(resolvedPaths).toEqual(["/repo"]);
  });

  test("routes close and reopen with the workspace target", async () => {
    const closeInputs: Array<{ workspaceId: string }> = [];
    const reopenInputs: Array<{ workspaceId: string }> = [];
    const settingsService = createWorkspaceSettingsServiceTestDouble({});
    const lifecycleService: Pick<
      WorkspaceLifecycleService,
      "closeWorkspace" | "reopenWorkspace" | "removeWorkspace"
    > = {
      closeWorkspace: (input) => {
        closeInputs.push(input);
        return Effect.succeed(catalog);
      },
      reopenWorkspace: (input) => {
        reopenInputs.push(input);
        return Effect.succeed(catalog);
      },
      removeWorkspace: () => Effect.succeed({ catalog, result: { removedWorktrees: [] } }),
    };
    const router = createRouter({
      handlers: createWorkspaceLifecycleCommandHandlers(settingsService, lifecycleService),
    });

    await expect(
      invokeHostCommand(router, "workspace_close", {
        workspaceId: "repo",
      }),
    ).resolves.toEqual(catalog);
    await expect(
      invokeHostCommand(router, "workspace_reopen", {
        workspaceId: "repo",
      }),
    ).resolves.toEqual(catalog);
    expect(closeInputs).toEqual([{ workspaceId: "repo" }]);
    expect(reopenInputs).toEqual([{ workspaceId: "repo" }]);
  });

  test("routes remove and maps the removal result", async () => {
    const removeInputs: Array<{
      workspaceId: string;
      removeTaskWorktrees: boolean;
    }> = [];
    const settingsService = createWorkspaceSettingsServiceTestDouble({});
    const lifecycleService: Pick<
      WorkspaceLifecycleService,
      "closeWorkspace" | "reopenWorkspace" | "removeWorkspace"
    > = {
      closeWorkspace: () => Effect.succeed(catalog),
      reopenWorkspace: () => Effect.succeed(catalog),
      removeWorkspace: (input) => {
        removeInputs.push(input);
        return Effect.succeed({ catalog, result: { removedWorktrees: ["/worktrees/task-1"] } });
      },
    };
    const router = createRouter({
      handlers: createWorkspaceLifecycleCommandHandlers(settingsService, lifecycleService),
    });

    await expect(
      invokeHostCommand(router, "workspace_remove", {
        workspaceId: "repo",
        removeTaskWorktrees: true,
      }),
    ).resolves.toEqual({ catalog, removedWorktrees: ["/worktrees/task-1"] });
    expect(removeInputs).toEqual([{ workspaceId: "repo", removeTaskWorktrees: true }]);

    await expect(
      invokeHostCommand(router, "workspace_remove", {
        workspaceId: "repo",
        removeTaskWorktrees: "yes",
      }),
    ).rejects.toThrow("workspace_remove input is invalid");
  });
});
