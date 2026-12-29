import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type AgentSessionLiveSnapshot,
  type RuntimeSessionScope,
  type RuntimeKind,
  defaultRuntimeProfileFromSetting,
} from "@openducktor/contracts";
import { createAgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { createDeniedToolPartRecords } from "../../../application/agent-sessions/denied-tool-part-records";
import { createRuntimeQueryAdapters } from "../../../application/runtimes/runtime-query-adapters";
import { readModelPreferences } from "../../../application/runtimes/runtime-model-selection";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { serverConfigOf } from "../../../config/server-settings";
import { createLiveSessionAdapterRegistry } from "../../agent-sessions/live-session-adapter-registry";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { createRunnerRuntimeSettingsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { createTestRuntimeProfileService } from "../../../test-support/runtime-profile-test-support";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { unexpectedRuntimeQueries } from "../../../test-support/runtime-query-test-doubles";
import {
  createGitPortTestDouble,
  createFilesystemPortTestDouble,
  createAgentSessionRuntimeAdapterTestDouble,
} from "../../../test-support/service-test-doubles";
import { createRemoteAgentSessionLive } from "./remote-agent-session-live";
import { createWorkStartGuardRelay } from "./work-start-guard-relay";

const startedAt = "2026-07-16T10:00:00.000Z";
const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo", workingDirectory: "/repo" };
const sessionScope = { kind: "workflow", workspaceId: "repo", taskId: "t", role: "build" } as const;
const parent = {
  ...scope,
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: "parent",
} as const;
const child = {
  ...scope,
  runtimeKind: "claude",
  runtimeProfileId: "team",
  externalSessionId: "child",
} as const;
const model = {
  runtimeKind: "claude",
  runtimeProfileId: "team",
  providerId: "claude",
  modelId: "opus",
} as const;
const runtimeId = "team-runtime";

test("the runner binds a Codex Builder to a named Claude profile before native activation and keeps that binding on later sends", async () => {
  const config = createDefaultGlobalConfig();
  const runtimeProfiles = createTestRuntimeProfileService({
    profiles: [
      defaultRuntimeProfileFromSetting("codex", { ...config.agentRuntimes.codex, enabled: true }),
      {
        ...defaultRuntimeProfileFromSetting("claude", {
          ...config.agentRuntimes.claude,
          enabled: true,
        }),
        id: "team",
        name: "Team",
      },
    ],
  });
  const snapshots = new Map<RuntimeKind, AgentSessionLiveSnapshot>();
  const adapterRegistry = createLiveSessionAdapterRegistry();
  const runtimeAdmission = {
    admit: <A, E, R>(_id: string, action: Effect.Effect<A, E, R>) => action,
  };
  const live = createAgentSessionLiveStateService({
    readModelPreferences: readModelPreferences(runtimeProfiles),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry,
    runtimeAdmission,
    publish: () => {},
    faultLog: () => Effect.void,
  });
  const activated: RuntimeSessionScope[] = [];
  const sent: unknown[] = [];
  for (const ref of [parent, child]) {
    const { runtimeKind, runtimeProfileId } = ref;
    await Effect.runPromise(
      live.registerRuntimeAdapter(
        createAgentSessionRuntimeAdapterTestDouble(
          {
            runtimeId: runtimeKind === "claude" ? runtimeId : "codex-runtime",
            runtimeKind,
            runtimeProfileId,
          },
          {
            isSessionReadOnly: () => Effect.succeed(true),
            listSnapshots: () =>
              Effect.succeed(
                [...snapshots.values()].filter((s) => s.ref.runtimeKind === runtimeKind),
              ),
            readSnapshot: () =>
              Effect.sync(() => {
                const session = snapshots.get(runtimeKind);
                return session
                  ? { type: "live" as const, session }
                  : { type: "missing" as const, ref };
              }),
            queries: {
              ...unexpectedRuntimeQueries,
              loadRuntimeCatalog: () =>
                Effect.succeed({
                  models: {
                    status: "available",
                    catalog: {
                      runtime: RUNTIME_DESCRIPTORS_BY_KIND.claude,
                      models: [
                        {
                          id: "opus",
                          modelId: "opus",
                          providerId: "claude",
                          providerName: "Claude",
                          modelName: "Opus",
                          variants: [],
                        },
                      ],
                      defaultModelsByProvider: { claude: "opus" },
                    },
                  },
                }),
            },
            startSession: (input) =>
              Effect.sync(() => {
                activated.push(input.sessionScope);
                snapshots.set(runtimeKind, {
                  ref,
                  runtimeProfileId,
                  activity: "idle",
                  startedAt,
                  title: "Chat",
                  pendingQuestions: [],
                  pendingApprovals: [],
                  contextUsage: null,
                });
                return { ...ref, startedAt, status: "idle" as const };
              }),
            sendUserMessage: (input) =>
              Effect.sync(() => {
                sent.push(input);
                return {
                  type: "user_message" as const,
                  externalSessionId: ref.externalSessionId,
                  timestamp: startedAt,
                  messageId: "message",
                  message: "Review",
                  parts: [{ kind: "text" as const, text: "Review" }],
                  state: "read" as const,
                };
              }),
          },
        ),
      ),
    );
  }
  const link = await openRunnerCoreLink(
    {
      runtimeSettings: createRunnerRuntimeSettingsTestDouble({ runtimeProfiles }),
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
        ]),
      }),
      git: createGitPortTestDouble({
        canonicalizePath: (path) => Effect.succeed(path),
        isGitRepository: () => Effect.succeed(true),
        readCheckout: () => Effect.succeed({ root: "/repo", commonDirectory: "/repo/.git" }),
        isRegisteredWorktree: () => Effect.succeed(true),
      }),
      filesystem: createFilesystemPortTestDouble({ canonicalize: (path) => Effect.succeed(path) }),
    },
    () =>
      testRunnerLiveDeps({
        live,
        adapterRegistry,
        resolveSessionProfileId: () => Effect.succeed(null),
        queryAdapters: createRuntimeQueryAdapters({
          adapterRegistry,
          deniedToolParts: createDeniedToolPartRecords(),
        }),
        runtimeRegistry: {
          status: () => Effect.succeed(null),
          requireReady: () =>
            Effect.succeed({
              runtimeId,
              kind: "claude",
              runtimeProfileId: "team",
              runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:7777" },
              startedAt,
              descriptor: RUNTIME_DESCRIPTORS_BY_KIND.claude,
            }),
          probeSessionStatus: () => Effect.die("Unexpected status"),
          stopSession: () => Effect.die("Unexpected stop"),
        },
      }),
    { "settings.agentRuntimesRead": () => Effect.succeed(serverConfigOf(config).agentRuntimes) },
  );
  const remote = createRemoteAgentSessionLive(
    link.runner,
    createWorkStartGuardRelay(link.runner),
    Effect.succeed(link.capabilities),
  );
  try {
    await Effect.runPromise(
      remote.startSession({
        ...scope,
        runtimeKind: "codex",
        sessionScope,
        systemPrompt: "Build",
        rolePolicy: {
          tools: ["odt_start_subagent", "odt_read_task", "odt_create_task"],
          readOnly: false,
        },
      }),
    );
    const started = await Effect.runPromise(
      remote.startSession({
        ...scope,
        runtimeKind: "claude",
        runtimeProfileId: "team",
        model,
        sessionScope,
        systemPrompt: "Review",
        delegation: { subagentId: "assignment", parent },
      }),
    );
    expect(started.delegation).toMatchObject({
      rolePolicy: { tools: ["odt_start_subagent", "odt_read_task"], readOnly: true },
      native: [{ kind: "claude" }],
    });
    expect(activated[1]?.subagent?.subagentId).toBe("assignment");
    expect(activated[1]?.subagent?.binding).toEqual(started.delegation);
    await Effect.runPromise(
      remote.sendUserMessage({
        ...child,
        sessionScope,
        delivery: "new_turn",
        parts: [{ kind: "text", text: "Review" }],
      }),
    );
    expect(sent[0]).toMatchObject({ resolvedQuestionRequestIds: [], sessionScope: activated[1] });
    await Effect.runPromise(
      remote.sendUserMessage({
        ...parent,
        sessionScope,
        delivery: "steer",
        parts: [{ kind: "text", text: "Done" }],
        notice: true,
      }),
    );
    expect(sent[1]).toMatchObject({ resolvedQuestionRequestIds: [], sessionScope });
    expect(activated[0]?.subagent).toBeUndefined();
  } finally {
    link.close();
  }
});
