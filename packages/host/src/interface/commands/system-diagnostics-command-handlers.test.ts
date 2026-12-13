import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, mock, test } from "bun:test";
import type { GitCheck, PathCheck, TaskStoreCheck, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  SystemDiagnosticsService,
  TaskStoreDiagnosticsService,
} from "../../application/diagnostics/system-diagnostics-service";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createSystemDiagnosticsCommandHandlers } from "./system-diagnostics-command-handlers";
import { createTaskStoreCheckCommandHandlers } from "./task-store-check-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

const pathCheckResult = { ok: true, error: null } satisfies PathCheck;
const gitCheckResult = {
  ok: true,
  executablePath: "/bin/git",
  version: "git version 2.50.0",
  error: null,
} satisfies GitCheck;

const taskStoreCheckResult = {
  repoStoreHealth: {
    category: "healthy",
    status: "ready",
    isReady: true,
    detail: null,
    databasePath: "/repo/.openducktor/tasks.db",
  },
  taskStoreOk: true,
  taskStorePath: "/repo/.openducktor/tasks.db",
  taskStoreError: null,
} satisfies TaskStoreCheck;

const createDiagnosticsService = () => {
  const pathCheck = mock((_forceRefresh?: boolean) => Effect.succeed(pathCheckResult));
  const gitCheck = mock(() => Effect.succeed(gitCheckResult));
  const taskStoreCheck = mock((_workspace: WorkspaceRef) => Effect.succeed(taskStoreCheckResult));
  const service = { pathCheck, gitCheck } satisfies SystemDiagnosticsService;
  const taskStore = { taskStoreCheck } satisfies TaskStoreDiagnosticsService;
  return { service, taskStore, pathCheck, gitCheck, taskStoreCheck };
};
const diagnosticsHandlers = (diagnostics: ReturnType<typeof createDiagnosticsService>) => ({
  ...createSystemDiagnosticsCommandHandlers(diagnostics.service),
  ...createTaskStoreCheckCommandHandlers(diagnostics.taskStore),
});
describe("createSystemDiagnosticsCommandHandlers", () => {
  test("routes diagnostics commands to the service", async () => {
    const diagnostics = createDiagnosticsService();
    const router = createHostCommandRouter({
      handlers: diagnosticsHandlers(diagnostics),
    });
    await expect(
      invokeHostCommand(router, "path_check", { runnerId: TEST_RUNNER_ID, force: true }),
    ).resolves.toEqual(pathCheckResult);
    await expect(
      invokeHostCommand(router, "task_store_check", { workspaceId: "repo" }),
    ).resolves.toEqual(taskStoreCheckResult);
    await expect(
      invokeHostCommand(router, "git_check", { runnerId: TEST_RUNNER_ID }),
    ).resolves.toEqual(gitCheckResult);
    expect(diagnostics.pathCheck).toHaveBeenCalledWith(true);
    expect(diagnostics.taskStoreCheck).toHaveBeenCalledWith({ workspaceId: "repo" });
    expect(diagnostics.gitCheck).toHaveBeenCalledWith();
  });
  test("requires a workspace for workspace-scoped diagnostics", async () => {
    const diagnostics = createDiagnosticsService();
    const router = createHostCommandRouter({
      handlers: diagnosticsHandlers(diagnostics),
    });
    await expect(invokeHostCommand(router, "task_store_check", {})).rejects.toThrow(
      "workspaceId is required.",
    );
    await expect(
      router.dispatch("path_check", { runnerId: TEST_RUNNER_ID, force: "true" }),
    ).rejects.toThrow("path_check input is invalid");
  });
});
