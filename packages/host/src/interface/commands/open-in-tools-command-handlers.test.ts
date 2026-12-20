import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { OpenInToolsService } from "../../application/system/open-in-tools-service";
import { HostOperationError } from "../../effect/host-errors";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createOpenInToolsCommandHandlers } from "./open-in-tools-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

const createRecordingService = () => {
  const calls: Array<{
    method: keyof OpenInToolsService;
    input: unknown;
  }> = [];
  const promiseService: OpenInToolsService = {
    listOpenInTools(input) {
      return Effect.sync(() => {
        calls.push({ method: "listOpenInTools", input });
        return [{ toolId: "finder", iconDataUrl: null }];
      });
    },
    openDirectoryInTool(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "openDirectoryInTool", input });
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    openFile(input) {
      return Effect.sync(() => {
        calls.push({ method: "openFile", input });
      });
    },
    openExternalUrl(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "openExternalUrl", input });
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  };
  const service: OpenInToolsService = promiseService;
  return { calls, service };
};
describe("createOpenInToolsCommandHandlers", () => {
  test("routes open-in system commands to the service", async () => {
    const { calls, service } = createRecordingService();
    const router = createHostCommandRouter({
      handlers: createOpenInToolsCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "system_list_open_in_tools", {
        runnerId: TEST_RUNNER_ID,
        forceRefresh: true,
      }),
    ).resolves.toEqual([{ toolId: "finder", iconDataUrl: null }]);
    await expect(
      invokeHostCommand(router, "system_open_directory_in_tool", {
        runnerId: TEST_RUNNER_ID,
        directoryPath: "/repo",
        toolId: "finder",
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      invokeHostCommand(router, "system_open_file", {
        runnerId: TEST_RUNNER_ID,
        filePath: "/repo/a.ts",
        target: { kind: "reveal" },
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      invokeHostCommand(router, "open_external_url", {
        runnerId: TEST_RUNNER_ID,
        url: "https://example.com",
      }),
    ).resolves.toEqual({ ok: true });
    expect(calls).toEqual([
      { method: "listOpenInTools", input: { runnerId: TEST_RUNNER_ID, forceRefresh: true } },
      {
        method: "openDirectoryInTool",
        input: { runnerId: TEST_RUNNER_ID, directoryPath: "/repo", toolId: "finder" },
      },
      {
        method: "openFile",
        input: { runnerId: TEST_RUNNER_ID, filePath: "/repo/a.ts", target: { kind: "reveal" } },
      },
      { method: "openExternalUrl", input: { url: "https://example.com" } },
    ]);
  });
});
