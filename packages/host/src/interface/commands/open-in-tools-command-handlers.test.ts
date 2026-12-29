import {
  createTestHostCommandRouter,
  invokeHostCommand,
} from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { OpenInToolsService } from "../../application/system/open-in-tools-service";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createOpenInToolsCommandHandlers } from "./open-in-tools-command-handlers";

const createRecordingService = () => {
  const calls: Array<{
    method: keyof OpenInToolsService;
    input: unknown;
  }> = [];
  const service: OpenInToolsService = {
    listOpenInTools(input) {
      return Effect.sync(() => {
        calls.push({ method: "listOpenInTools", input });
        return [{ toolId: "finder", iconDataUrl: null }];
      });
    },
    openDirectoryInTool(input) {
      return Effect.sync(() => {
        calls.push({ method: "openDirectoryInTool", input });
      });
    },
    openFile(input) {
      return Effect.sync(() => {
        calls.push({ method: "openFile", input });
      });
    },
    openExternalUrl(input) {
      return Effect.sync(() => {
        calls.push({ method: "openExternalUrl", input });
      });
    },
  };
  return { calls, service };
};
describe("createOpenInToolsCommandHandlers", () => {
  test("routes open-in system commands to the service", async () => {
    const { calls, service } = createRecordingService();
    const router = createTestHostCommandRouter({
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
