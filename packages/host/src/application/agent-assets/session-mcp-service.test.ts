import { repoConfigSchema } from "@openducktor/contracts";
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

const createHarness = (runtimeOptions: SessionMcpRuntimeOptions) => {
  const readyProfiles: string[] = [];
  const resolvedScopes: Array<{ runtimeKind: string; runtimeProfileId: string }> = [];
  const agentAssets = {
    ...unexpectedAgentAssets(),
    sessionMcpServers: () => Effect.succeed(runtimeOptions),
  };
  const service = createSessionMcpService({
    runtimeRegistry: {
      requireReady: (profileId, options) => {
        expect(options).toEqual({ waitForFirstStart: true });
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
            checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo" },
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

    const resolved = await Effect.runPromise(
      service.resolveStrict({
        workspaceId: "ws-1",
        runtimeKind: "claude",
        sessionDirectory: "/repo",
        overrides: { github: true, linear: true },
      }),
    );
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

    await expect(
      Effect.runPromise(
        service.resolveStrict({
          workspaceId: "ws-1",
          runtimeKind: "claude",
          sessionDirectory: "/repo",
          overrides: { unknownServer: false },
        }),
      ),
    ).rejects.toBeInstanceOf(HostValidationError);

    await expect(
      Effect.runPromise(
        service.resolveStrict({
          workspaceId: "ws-1",
          runtimeKind: "claude",
          sessionDirectory: "/repo",
          overrides: { managed: true },
        }),
      ),
    ).rejects.toBeInstanceOf(HostValidationError);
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
    const reconciled = await Effect.runPromise(
      service.resolveStrict({
        workspaceId: "ws-1",
        runtimeKind: "claude",
        sessionDirectory: "/repo",
        overrides: { removedServer: false, managed: true, github: false },
        inheritedOverrides: { removedServer: false, managed: true },
      }),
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
      Effect.runPromise(
        service.resolveStrict({
          workspaceId: "ws-1",
          runtimeKind: "claude",
          sessionDirectory: "/repo",
          overrides: { removedServer: false, brandNewUnknown: false },
          inheritedOverrides: { removedServer: false },
        }),
      ),
    ).rejects.toBeInstanceOf(HostValidationError);

    // Fresh choice for a locked server (not unchanged from inherited) is still strictly rejected.
    await expect(
      Effect.runPromise(
        service.resolveStrict({
          workspaceId: "ws-1",
          runtimeKind: "claude",
          sessionDirectory: "/repo",
          overrides: { managed: true },
          inheritedOverrides: {},
        }),
      ),
    ).rejects.toBeInstanceOf(HostValidationError);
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
