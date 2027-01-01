import { expect, mock, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostResourceError } from "../../effect/host-errors";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createModelCatalogPreviewService } from "./model-catalog-preview-service";

const catalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [],
  defaultModelsByProvider: {},
};

/** The service of the Git repository `/repo` with the OpenCode runtime. */
const createService = (
  overrides: Partial<Parameters<typeof createModelCatalogPreviewService>[0]>,
) =>
  createModelCatalogPreviewService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    gitPort: {
      canonicalizePath: () => Effect.succeed("/repo"),
      isGitRepository: () => Effect.succeed(true),
    },
    runtimeDefinitionsService: { listRuntimeDefinitions: () => [OPENCODE_RUNTIME_DESCRIPTOR] },
    homeDirectory: () => "/home/user",
    readModels: () => Effect.succeed(catalog),
    ...overrides,
  });

test("reads models for a canonical Git repository without a saved workspace", async () => {
  const readModels = mock(() => Effect.succeed(catalog));
  const service = createService({
    gitPort: {
      canonicalizePath: () => Effect.succeed("/canonical/repo"),
      isGitRepository: () => Effect.succeed(true),
    },
    readModels,
  });
  const result = await Effect.runPromise(
    service({ runnerId: TEST_RUNNER_ID, repoPath: "/chosen/repo", runtimeKind: "opencode" }),
  );
  expect(readModels).toHaveBeenCalledWith({
    runnerId: TEST_RUNNER_ID,
    repoPath: "/canonical/repo",
    runtimeKind: "opencode",
  });
  expect(result.models).toEqual({ status: "available", catalog });
});

test("reads models in the home folder when the runner has no repository", async () => {
  const readModels = mock(() => Effect.succeed(catalog));
  const service = createService({
    gitPort: {
      canonicalizePath: (folder) => Effect.succeed(folder),
      isGitRepository: () => Effect.succeed(false),
    },
    readModels,
  });
  await Effect.runPromise(service({ runnerId: TEST_RUNNER_ID, runtimeKind: "opencode" }));
  expect(readModels).toHaveBeenCalledWith({
    runnerId: TEST_RUNNER_ID,
    repoPath: "/home/user",
    runtimeKind: "opencode",
  });
});

test("rejects a non-Git folder before starting a catalog reader", async () => {
  const readModels = mock(() => Effect.succeed(catalog));
  const service = createService({
    gitPort: {
      canonicalizePath: () => Effect.succeed("/not-git"),
      isGitRepository: () => Effect.succeed(false),
    },
    readModels,
  });
  const error = await Effect.runPromise(
    Effect.flip(
      service({ runnerId: TEST_RUNNER_ID, repoPath: "/not-git", runtimeKind: "opencode" }),
    ),
  );
  expect(error.failure.code).toBe("scope_mismatch");
  expect(readModels).not.toHaveBeenCalled();
});

test("rejects an unavailable runtime before starting a catalog reader", async () => {
  const readModels = mock(() => Effect.succeed(catalog));
  const service = createService({
    runtimeDefinitionsService: { listRuntimeDefinitions: () => [] },
    readModels,
  });

  const error = await Effect.runPromise(
    Effect.flip(service({ runnerId: TEST_RUNNER_ID, repoPath: "/repo", runtimeKind: "opencode" })),
  );
  expect(error.failure.code).toBe("runtime_unavailable");
  expect(readModels).not.toHaveBeenCalled();
});

test("reports native catalog failures and rejects a mismatched runtime", async () => {
  const failed = createService({
    readModels: () =>
      Effect.fail(
        new HostOperationError({
          operation: "preview.read",
          message: "OpenCode could not list providers.",
        }),
      ),
  });
  const failure = await Effect.runPromise(
    Effect.flip(failed({ runnerId: TEST_RUNNER_ID, repoPath: "/repo", runtimeKind: "opencode" })),
  );
  expect(failure.failure.code).toBe("request_failed");
  expect(failure.message).toContain("could not list providers");

  const mismatched = createService({
    readModels: () => Effect.succeed({ ...catalog, runtime: undefined }),
  });
  const identity = await Effect.runPromise(
    Effect.flip(
      mismatched({ runnerId: TEST_RUNNER_ID, repoPath: "/repo", runtimeKind: "opencode" }),
    ),
  );
  expect(identity.failure.code).toBe("invalid_runtime_response");
});

test("maps disabled and removed runtime profile errors to runtime_unavailable", async () => {
  const service = createService({
    readModels: () =>
      Effect.fail(
        new HostResourceError({
          resource: "agent_runtime",
          operation: "runtimeProfiles.resolveLaunchSettings",
          message:
            'Runtime profile "Work" (OpenCode) is disabled. Enable it in Settings > Agent runtimes or choose another runtime profile.',
          details: {
            runtimeKind: "opencode",
            runtimeProfileId: "opencode-work",
            state: "disabled",
            nextAction: "Enable it in Settings > Agent runtimes or choose another runtime profile.",
          },
        }),
      ),
  });

  const failure = await Effect.runPromise(
    Effect.flip(
      service({
        runnerId: TEST_RUNNER_ID,
        repoPath: "/repo",
        runtimeKind: "opencode",
        runtimeProfileId: "opencode-work",
      }),
    ),
  );
  expect(failure.failure.code).toBe("runtime_unavailable");
  expect(failure.message).toContain('"Work"');
  expect(failure.message).toContain("disabled");
});
