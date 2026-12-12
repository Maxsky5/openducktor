import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import { createSessionProfileResolver } from "./session-profile-resolver";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

describe("createSessionProfileResolver", () => {
  test("resolves from started roots, persisted store, and normalized transcript refs in order", async () => {
    const persisted = new Map<string, string>([["claude:root-session", "claude-work"]]);
    const resolver = createSessionProfileResolver({
      readStartedRoots: (scope) =>
        scope.workspaceId === "ws-1"
          ? [
              {
                runnerId: TEST_RUNNER_ID,
                workspaceId: "ws-1",
                runtimeKind: "codex",
                runtimeProfileId: "codex-work",
                workingDirectory: "/repo/wt",
                externalSessionId: "started-1",
                sessionScope: { kind: "repository", workspaceId: "ws-1" },
              },
            ]
          : [],
      profileStore: {
        findSessionProfileId: ({ runtimeKind, externalSessionId }) =>
          Effect.succeed(persisted.get(`${runtimeKind}:${externalSessionId}`) ?? null),
      },
      normalizeSessionRef: (ref) =>
        ref.runtimeKind === "claude" && ref.externalSessionId.includes("/")
          ? { ...ref, externalSessionId: ref.externalSessionId.split("/")[0]! }
          : null,
    });

    expect(
      await Effect.runPromise(
        resolver.findPersistedProfileId({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          runtimeKind: "codex",
          workingDirectory: "/repo/wt",
          externalSessionId: "started-1",
        }),
      ),
    ).toBe("codex-work");

    expect(
      await Effect.runPromise(
        resolver.findPersistedProfileId({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          runtimeKind: "claude",
          externalSessionId: "root-session/subagent-42",
        }),
      ),
    ).toBe("claude-work");
  });

  test("probes live adapters and parent chains when persisted lookup misses", async () => {
    const registry = createLiveSessionAdapterRegistry();
    const adapter = createAgentSessionRuntimeAdapterTestDouble(
      { runtimeId: "rt-work", runtimeKind: "opencode", runtimeProfileId: "opencode-work" },
      {
        readSnapshot: (ref) => Effect.succeed({ type: "missing", ref }),
        queries: {
          ...createAgentSessionRuntimeAdapterTestDouble(
            { runtimeId: "rt-work", runtimeKind: "opencode", runtimeProfileId: "opencode-work" },
            {},
          ).queries,
          resolveSessionParent: (ref) =>
            Effect.succeed(ref.externalSessionId === "child-1" ? "parent-1" : null),
        },
      },
    );
    await Effect.runPromise(registry.register(adapter));

    const resolver = createSessionProfileResolver({
      profileStore: {
        findSessionProfileId: ({ externalSessionId }) =>
          Effect.succeed(externalSessionId === "parent-1" ? "opencode-work" : null),
      },
    });

    expect(
      await Effect.runPromise(
        resolver.findOwnerProfileId(
          {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "ws-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/wt",
            externalSessionId: "child-1",
          },
          { adapterRegistry: registry, probeParents: true },
        ),
      ),
    ).toBe("opencode-work");
  });
});
