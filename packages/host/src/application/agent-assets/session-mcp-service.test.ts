import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { NO_PROJECT_WORKSPACE_ID, repoConfigSchema } from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { SessionMcpRuntimeOptions } from "../../ports/runtime-agent-asset-port";
import { unexpectedAgentAssets } from "../../test-support/agent-asset-test-doubles";
import {
  createGitPortTestDouble,
  unexpectedEffectCall,
} from "../../test-support/service-test-doubles";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionMcpService } from "./session-mcp-service";

const createHarness = (
  runtimeOptions: SessionMcpRuntimeOptions,
  sessionFolders = createSessionFoldersTestDouble(),
) => {
  const readyProfiles: string[] = [];
  const resolvedScopes: Array<{ runtimeKind: string; runtimeProfileId: string }> = [];
  const agentAssets = {
    ...unexpectedAgentAssets(),
    sessionMcpServers: () => Effect.succeed(runtimeOptions),
  };
  const service = createSessionMcpService({
    sessionFolders,
    runtimeRegistry: {
      requireReady: (profileId) => {
        readyProfiles.push(profileId);
        return Effect.succeed({});
      },
    },
    adapterRegistry: {
      resolveForScope: (scope) => {
        resolvedScopes.push(scope);
        return Effect.succeed({ agentAssets });
      },
    },
    settings: {
      getLocalRepoConfig: (workspace) =>
        Effect.succeed(
          repoConfigSchema.parse({
            workspaceId: workspace.workspaceId,
            workspaceName: "Repo",
            environment: {},
            checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
            defaultTargetBranch: { remote: "origin", branch: "main" },
          }),
        ),
    },
    taskTargets: {
      resolveTaskTarget: unexpectedEffectCall("task targets", "resolveTaskTarget"),
    },
    git: createGitPortTestDouble({
      canonicalizePath: (path: string) => Effect.succeed(path),
    }),
    homeDirectory: () => "/home/tester",
  });
  return { service, readyProfiles, resolvedScopes };
};

type Overrides = Record<string, boolean>;

const strict = (
  service: ReturnType<typeof createHarness>["service"],
  overrides: Overrides,
  inheritedOverrides?: Overrides,
) =>
  Effect.runPromise(
    service.resolveStrict({
      workspaceId: "ws-1",
      runtimeKind: "claude",
      sessionDirectory: "/repo",
      overrides,
      inheritedOverrides,
    }),
  );

describe("SessionMcpService", () => {
  const baseOptions: SessionMcpRuntimeOptions = {
    note: null,
    servers: [
      {
        option: {
          name: "github",
          defaultEnabled: true,
          lockedReason: null,
          settingsAction: null,
        },
        definition: null,
      },
      {
        option: {
          name: "linear",
          defaultEnabled: false,
          lockedReason: null,
          settingsAction: null,
        },
        definition: { type: "http", url: "https://mcp.example/linear" },
      },
      {
        option: {
          name: "managed",
          defaultEnabled: false,
          lockedReason: "Blocked by managed policy.",
          settingsAction: "agent_assets",
        },
        definition: null,
      },
    ],
  };

  test("options and resolveStrict pass runtimeProfileId to runtime and adapter registries", async () => {
    const { service, readyProfiles, resolvedScopes } = createHarness(baseOptions);

    await Effect.runPromise(
      service.options({
        runnerId: TEST_RUNNER_ID,
        workspace: { workspaceId: "ws-1" },
        runtimeKind: "opencode",
        target: { workingDirectory: null },
      }),
    );
    expect(readyProfiles).toEqual(["opencode"]);
    expect(resolvedScopes).toEqual([{ runtimeKind: "opencode", runtimeProfileId: "opencode" }]);

    await Effect.runPromise(
      service.resolveStrict({
        workspaceId: "ws-1",
        runtimeKind: "claude",
        runtimeProfileId: "claude:work",
        sessionDirectory: "/repo",
        overrides: { linear: true },
      }),
    );
    expect(resolvedScopes[1]).toEqual({
      runtimeKind: "claude",
      runtimeProfileId: "claude:work",
    });
  });

  test("resolveStrict builds launch plan, omits default-matching overrides, and rejects unknown, locked, or reserved names", async () => {
    const { service } = createHarness(baseOptions);

    const resolved = await strict(service, { github: true, linear: true });
    expect(resolved.effectiveOverrides).toEqual({ linear: true });
    expect(resolved.plan).toEqual({
      onRuntimeFailure: "fail",
      overrides: [
        {
          name: "linear",
          enabled: true,
          definition: { type: "http", url: "https://mcp.example/linear" },
        },
      ],
    });

    await expect(strict(service, { unknownServer: false })).rejects.toBeInstanceOf(
      HostValidationError,
    );

    await expect(strict(service, { managed: true })).rejects.toBeInstanceOf(HostValidationError);
  });

  test("a No project session without a folder reads the user servers from the data folder", async () => {
    const { service } = createHarness(
      { servers: [], note: null },
      createSessionFoldersTestDouble({ dataFolder: () => Effect.succeed("/data") }),
    );
    const workspaceId = NO_PROJECT_WORKSPACE_ID;
    const options = await Effect.runPromise(
      service.options({
        runnerId: TEST_RUNNER_ID,
        workspace: { workspaceId },
        runtimeKind: "claude",
        target: { workingDirectory: null },
      }),
    );
    expect(options.workingDirectory).toBe("/data");
    const resolved = service.resolveStrict({
      workspaceId,
      runtimeKind: "claude",
      sessionDirectory: null,
      overrides: { gone: false },
      inheritedOverrides: { gone: false },
    });
    expect((await Effect.runPromise(resolved)).effectiveOverrides).toBeUndefined();
  });

  test("resolveLenient prunes removed servers, reports notices for locked overrides, and preserves valid overrides", async () => {
    const { service } = createHarness(baseOptions);

    const resolved = await Effect.runPromise(
      service.resolveLenient({
        workspaceId: "ws-1",
        runtimeKind: "claude",
        sessionDirectory: "/repo",
        overrides: { github: false, removedServer: false, managed: true },
      }),
    );

    expect(resolved.changed).toBe(true);
    expect(resolved.prunedOverrides).toEqual({ github: false, managed: true });
    expect(resolved.notices).toHaveLength(2);
    expect(resolved.notices.map((notice) => notice.serverName)).toEqual([
      "removedServer",
      "managed",
    ]);
    expect(resolved.plan).toEqual({
      onRuntimeFailure: "notice",
      overrides: [{ name: "github", enabled: false, definition: null }],
    });
  });

  test("resolveStrict reconciles unchanged inherited overrides while strictly rejecting fresh invalid edits", async () => {
    const { service } = createHarness(baseOptions);

    // Unchanged inherited removed + newly locked entries do not block toggling an available server.
    const reconciled = await strict(
      service,
      { removedServer: false, managed: true, github: false },
      { removedServer: false, managed: true },
    );
    expect(reconciled.effectiveOverrides).toEqual({ managed: true, github: false });
    expect(reconciled.notices.map((notice) => notice.serverName)).toEqual([
      "removedServer",
      "managed",
    ]);
    expect(reconciled.plan).toEqual({
      onRuntimeFailure: "fail",
      overrides: [{ name: "github", enabled: false, definition: null }],
    });

    // Fresh choice for a removed server is still strictly rejected.
    await expect(
      strict(service, { removedServer: false, brandNewUnknown: false }, { removedServer: false }),
    ).rejects.toBeInstanceOf(HostValidationError);

    // Fresh choice for a locked server (not unchanged from inherited) is still strictly rejected.
    await expect(strict(service, { managed: true }, {})).rejects.toBeInstanceOf(
      HostValidationError,
    );
  });

  test("options resolves against the requested named runtimeProfileId instead of the default profile", async () => {
    const { service, readyProfiles, resolvedScopes } = createHarness(baseOptions);

    await Effect.runPromise(
      service.options({
        runnerId: TEST_RUNNER_ID,
        workspace: { workspaceId: "ws-1" },
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        target: { workingDirectory: null },
      }),
    );

    expect(readyProfiles).toEqual(["codex-work"]);
    expect(resolvedScopes).toEqual([{ runtimeKind: "codex", runtimeProfileId: "codex-work" }]);
  });
});
