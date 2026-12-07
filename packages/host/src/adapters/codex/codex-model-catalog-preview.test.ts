import { describe, expect, jest, mock, test } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { ProcessTreeTerminator } from "../../infrastructure/process/process-tree";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { createTestRuntimeProfileService } from "../../test-support/runtime-profile-test-support";
import type { CodexChildProcess } from "./codex-runtime-cleanup";
import { createCodexModelCatalogPreview } from "./codex-model-catalog-preview";

const executablePath = join(process.cwd(), `missing-codex-preview-${process.pid}`);
const createToolDiscovery = (): ToolDiscoveryPort => {
  const resolved = {
    displayLabel: "Codex",
    path: executablePath,
    sourceCategory: "provided_path" as const,
  };
  return {
    discoverTool: () => Effect.succeed(resolved),
    resolveTool: () => Effect.succeed(resolved),
    resolveToolPath: () => Effect.succeed(executablePath),
    validateToolPath: () => Effect.succeed(resolved),
  };
};

const createPreview = (
  overrides: Partial<Parameters<typeof createCodexModelCatalogPreview>[0]> = {},
) =>
  createCodexModelCatalogPreview({
    toolDiscovery: createToolDiscovery(),
    runtimeProfileService: createTestRuntimeProfileService({
      profiles: [
        {
          id: "codex",
          runtimeKind: "codex",
          name: "Codex",
          enabled: true,
          executablePath,
          loginFolder: null,
          arguments: [],
          environment: [],
        },
      ],
    }),
    clientVersion: "test",
    ...overrides,
  });

test("a failed Codex preview spawn reports an error without crashing the host", async () => {
  const readModels = createPreview();

  const failure = await Effect.runPromise(Effect.flip(readModels(process.cwd())));
  expect(failure._tag).toBe("HostOperationError");
  await new Promise<void>((resolve) => setImmediate(resolve));
});

describe("Codex model catalog preview lifecycle", () => {
  const serverScript = (modelReply: "catalog" | "none" | "error") => `
    let input = "";
    process.stdin.on("data", (chunk) => {
      input += chunk.toString();
      while (input.includes("\\n")) {
        const end = input.indexOf("\\n");
        const line = input.slice(0, end);
        input = input.slice(end + 1);
        const request = JSON.parse(line);
        if (request.method === "initialize") {
          process.stdout.write(JSON.stringify({ id: request.id, result: {
            codexHome: "/tmp", platformFamily: "unix", platformOs: "linux", userAgent: "test"
          } }) + "\\n");
        }
        if (request.method === "model/list" && ${modelReply === "catalog"}) {
          process.stdout.write(JSON.stringify({ id: request.id, result: {
            data: [], nextCursor: null
          } }) + "\\n");
        }
        if (request.method === "model/list" && ${modelReply === "error"}) {
          process.stdout.write(JSON.stringify({ id: request.id, error: {
            code: -32603, message: "Model read failed"
          } }) + "\\n");
        }
        if (request.method === "model/list" && ${modelReply === "none"}) {
          process.stderr.write("model/list received\\n");
        }
      }
    });
  `;

  test("reads the catalog and releases its transport and child", async () => {
    const children: CodexChildProcess[] = [];
    const processTreeTerminator: ProcessTreeTerminator = mock(() =>
      Effect.sync(() => {
        children[0]?.kill();
      }),
    );
    const readModels = createPreview({
      processTreeTerminator,
      spawnProcess: (_command, _args, options) => {
        const child = spawn(process.execPath, ["-e", serverScript("catalog")], options);
        children.push(child);
        return child;
      },
    });

    const catalog = await Effect.runPromise(readModels(process.cwd()));

    expect(catalog.models).toEqual([]);
    expect(processTreeTerminator).toHaveBeenCalledTimes(1);
    expect(children[0]?.stdin.destroyed).toBe(true);
    expect(children[0]?.killed).toBe(true);
  });

  test("times out an unanswered preview request and still releases the child", async () => {
    const children: CodexChildProcess[] = [];
    const received = Promise.withResolvers<void>();
    const processTreeTerminator: ProcessTreeTerminator = mock(() =>
      Effect.sync(() => {
        children[0]?.kill();
      }),
    );
    const readModels = createPreview({
      processTreeTerminator,
      requestTimeoutMs: 500,
      spawnProcess: (_command, _args, options) => {
        const child = spawn(process.execPath, ["-e", serverScript("none")], options);
        child.stderr.once("data", () => received.resolve());
        children.push(child);
        return child;
      },
    });

    jest.useFakeTimers();
    try {
      const result = Effect.runPromise(Effect.flip(readModels(process.cwd())));
      await Promise.race([
        received.promise,
        result.then((failure) => {
          throw failure;
        }),
      ]);
      jest.advanceTimersByTime(500);
      const failure = await result;

      expect(failure._tag).toBe("HostOperationError");
      expect(failure.message).toContain(
        "Timed out waiting for Codex app-server request model/list",
      );
      expect(processTreeTerminator).toHaveBeenCalledTimes(1);
      expect(children[0]?.stdin.destroyed).toBe(true);
      expect(children[0]?.killed).toBe(true);
    } finally {
      jest.useRealTimers();
      const child = children[0];
      if (child && !child.killed) child.kill();
    }
  });

  test("reports both a model read failure and a cleanup failure", async () => {
    const children: CodexChildProcess[] = [];
    const processTreeTerminator: ProcessTreeTerminator = () =>
      Effect.sync(() => {
        children[0]?.kill();
      }).pipe(
        Effect.andThen(
          Effect.fail(
            new HostOperationError({
              operation: "test.cleanup",
              message: "Codex cleanup failed",
            }),
          ),
        ),
      );
    const readModels = createPreview({
      processTreeTerminator,
      spawnProcess: (_command, _args, options) => {
        const child = spawn(process.execPath, ["-e", serverScript("error")], options);
        children.push(child);
        return child;
      },
    });

    const failure = await Effect.runPromise(Effect.flip(readModels(process.cwd())));

    expect(failure.message).toContain("model/list");
    expect(failure.message).toContain("Model read failed");
    expect(failure.message).toContain("Codex cleanup failed");
    expect(children[0]?.killed).toBe(true);
  });
});
