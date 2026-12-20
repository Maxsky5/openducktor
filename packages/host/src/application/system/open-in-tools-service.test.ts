import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import type {
  SystemOpenFileTarget,
  SystemOpenInToolId,
  SystemOpenInToolInfo,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostPathNotFoundError } from "../../effect/host-errors";
import type { OpenInToolsPort } from "../../ports/open-in-tools-port";
import { createOpenInToolsService as createEffectOpenInToolsService } from "./open-in-tools-service";

const createOpenInToolsService = (...args: Parameters<typeof createEffectOpenInToolsService>) =>
  createEffectOpenInToolsService(...args);
type FakeOpenInToolsPortInput = {
  canonicalPaths?: Record<string, string>;
  directories?: string[];
  files?: string[];
  discoveredTools?: SystemOpenInToolInfo[][];
};
const createFakeOpenInToolsPort = ({
  canonicalPaths = {},
  directories = [],
  files = [],
  discoveredTools = [],
}: FakeOpenInToolsPortInput = {}) => {
  const openedFiles: Array<{ filePath: string; target: SystemOpenFileTarget }> = [];
  const launches: Array<{
    directoryPath: string;
    toolId: SystemOpenInToolId;
  }> = [];
  const externalUrls: string[] = [];
  let discoveryCount = 0;
  const port: OpenInToolsPort = {
    canonicalizePath(directoryPath) {
      if (directoryPath.startsWith("/gone/"))
        return Effect.fail(
          new HostPathNotFoundError({
            operation: "test.realpath",
            path: directoryPath,
            message: "ENOENT",
          }),
        );
      return Effect.tryPromise({
        try: async () => {
          const canonicalPath = canonicalPaths[directoryPath];
          if (!canonicalPath) {
            throw new Error(`missing directory fixture: ${directoryPath}`);
          }
          return canonicalPath;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    isDirectory(directoryPath) {
      return Effect.tryPromise({
        try: async () => {
          return directories.includes(directoryPath);
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    isFile(filePath) {
      return Effect.succeed(files.includes(filePath));
    },
    openFile(filePath, target) {
      return Effect.sync(() => void openedFiles.push({ filePath, target }));
    },
    discoverOpenInTools() {
      return Effect.tryPromise({
        try: async () => {
          const result = discoveredTools[discoveryCount] ?? [];
          discoveryCount += 1;
          return result;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    openDirectoryInTool(directoryPath, toolId) {
      return Effect.tryPromise({
        try: async () => {
          launches.push({ directoryPath, toolId });
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    openExternalUrl(url) {
      return Effect.tryPromise({
        try: async () => {
          externalUrls.push(url);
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
  return {
    get discoveryCount() {
      return discoveryCount;
    },
    launches,
    openedFiles,
    externalUrls,
    port,
  };
};
describe("createOpenInToolsService", () => {
  test("caches discovered tools until force refresh is requested", async () => {
    const fake = createFakeOpenInToolsPort({
      discoveredTools: [
        [{ toolId: "finder", iconDataUrl: null }],
        [{ toolId: "ghostty", iconDataUrl: null }],
      ],
    });
    const service = createOpenInToolsService(fake.port, { clock: () => 1000 });
    await expect(
      Effect.runPromise(service.listOpenInTools({ runnerId: TEST_RUNNER_ID })),
    ).resolves.toEqual([{ toolId: "finder", iconDataUrl: null }]);
    await expect(
      Effect.runPromise(service.listOpenInTools({ runnerId: TEST_RUNNER_ID })),
    ).resolves.toEqual([{ toolId: "finder", iconDataUrl: null }]);
    await expect(
      Effect.runPromise(service.listOpenInTools({ runnerId: TEST_RUNNER_ID, forceRefresh: true })),
    ).resolves.toEqual([{ toolId: "ghostty", iconDataUrl: null }]);
    expect(fake.discoveryCount).toBe(2);
  });
  test("launches a validated canonical directory", async () => {
    const fake = createFakeOpenInToolsPort({
      canonicalPaths: { "/repo": "/canonical/repo" },
      directories: ["/canonical/repo"],
    });
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(
        service.openDirectoryInTool({
          runnerId: TEST_RUNNER_ID,
          directoryPath: "/repo",
          toolId: "vscode",
        }),
      ),
    ).resolves.toBeUndefined();
    expect(fake.launches).toEqual([{ directoryPath: "/canonical/repo", toolId: "vscode" }]);
  });
  test("rejects missing directories before launching", async () => {
    const fake = createFakeOpenInToolsPort();
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(
        service.openDirectoryInTool({
          runnerId: TEST_RUNNER_ID,
          directoryPath: "/missing",
          toolId: "finder",
        }),
      ),
    ).rejects.toThrow("Directory does not exist: /missing");
    expect(fake.launches).toEqual([]);
  });
  test("rejects non-directory paths before launching", async () => {
    const fake = createFakeOpenInToolsPort({
      canonicalPaths: { "/file.txt": "/canonical/file.txt" },
    });
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(
        service.openDirectoryInTool({
          runnerId: TEST_RUNNER_ID,
          directoryPath: "/file.txt",
          toolId: "finder",
        }),
      ),
    ).rejects.toThrow("Path is not a directory: /file.txt");
    expect(fake.launches).toEqual([]);
  });
  test("opens a validated canonical file", async () => {
    const fake = createFakeOpenInToolsPort({
      canonicalPaths: { "/repo/a.ts": "/canonical/repo/a.ts" },
      files: ["/canonical/repo/a.ts"],
    });
    const service = createOpenInToolsService(fake.port);
    await Effect.runPromise(
      service.openFile({
        runnerId: TEST_RUNNER_ID,
        filePath: "/repo/a.ts",
        target: { kind: "reveal" },
      }),
    );
    expect(fake.openedFiles).toEqual([
      { filePath: "/canonical/repo/a.ts", target: { kind: "reveal" } },
    ]);
  });
  test("reports a missing file", async () => {
    const fake = createFakeOpenInToolsPort();
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(
        service.openFile({
          runnerId: TEST_RUNNER_ID,
          filePath: "/gone/a.ts",
          target: { kind: "default_app" },
        }),
      ),
    ).rejects.toThrow("The file no longer exists: /gone/a.ts");
  });
  test("rejects a directory and a file manager tool before opening", async () => {
    const fake = createFakeOpenInToolsPort({
      canonicalPaths: { "/repo": "/canonical/repo", "/repo/a.ts": "/canonical/repo/a.ts" },
      directories: ["/canonical/repo"],
      files: ["/canonical/repo/a.ts"],
    });
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(
        service.openFile({
          runnerId: TEST_RUNNER_ID,
          filePath: "/repo",
          target: { kind: "reveal" },
        }),
      ),
    ).rejects.toThrow("Path is not a file: /repo");
    await expect(
      Effect.runPromise(
        service.openFile({
          runnerId: TEST_RUNNER_ID,
          filePath: "/repo/a.ts",
          target: { kind: "tool", toolId: "finder" },
        }),
      ),
    ).rejects.toThrow("Use reveal to show a file in a file manager.");
    expect(fake.openedFiles).toEqual([]);
  });
  test("opens validated external http URLs", async () => {
    const fake = createFakeOpenInToolsPort();
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(service.openExternalUrl({ url: " https://example.com/path?q=1 " })),
    ).resolves.toBeUndefined();
    expect(fake.externalUrls).toEqual(["https://example.com/path?q=1"]);
  });
  test("rejects non-http external URLs", async () => {
    const fake = createFakeOpenInToolsPort();
    const service = createOpenInToolsService(fake.port);
    await expect(
      Effect.runPromise(service.openExternalUrl({ url: "file:///tmp/report" })),
    ).rejects.toThrow("Only http and https URLs can be opened from OpenDucktor.");
    expect(fake.externalUrls).toEqual([]);
  });
});
