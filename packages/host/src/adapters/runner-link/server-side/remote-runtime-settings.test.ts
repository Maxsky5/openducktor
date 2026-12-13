import { invokeHostCommand } from "../../../test-support/invoke-host-command";
import { afterEach, describe, expect, test } from "bun:test";
import {
  RELAYED_RUNNER_COMMANDS,
  settingsSnapshotSaveInputSchema,
  type HostEventEnvelope,
  type RuntimeKind,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  SettingsWriteResult,
  WorkspaceSettingsError,
} from "../../../application/workspaces/workspace-settings-model";
import { saveSettingsSnapshotWith } from "../../../application/workspaces/workspace-settings-snapshot";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type { RuntimeProfileDbWritePlan } from "../../../ports/runtime-profile-store-port";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  createRunnerRuntimeSettingsTestDouble,
  createUsageIndexTestDouble,
} from "../../../test-support/runner-machine-test-ports";
import { createRunnerStoreTestPorts } from "../../../test-support/runner-store-test-doubles";
import { createTestRuntimeProfileService } from "../../../test-support/runtime-profile-test-support";
import { createSettingsConfigTestDouble } from "../../../test-support/service-test-doubles";
import { testWorkflowSettings } from "../../../test-support/task-workflows";
import type { UsageSourceLocation } from "../../../ports/usage-index-port";
import { createRemoteRunnerSettings } from "./remote-runner-store";
import { createRemoteRuntimeProfileSettings, createRemoteUsage } from "./remote-runtime-settings";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const codexWork: RuntimeProfileSettings = {
  id: "codex-work",
  runtimeKind: "codex",
  name: "Codex Work",
  enabled: true,
  executablePath: "/bin/codex",
  loginFolder: null,
  arguments: [],
  environment: [],
};

/** A runner core with test runtime profiles. Each saved profile plan goes to `saved`. */
const openRemoteRuntimeSettings = async (
  overrides: Parameters<typeof createRunnerRuntimeSettingsTestDouble>[0] = {},
  serverRequests: Parameters<typeof openRunnerCoreLink>[2] = {},
  onHostEvent?: (envelope: HostEventEnvelope) => void,
) => {
  const saved: { plan?: RuntimeProfileDbWritePlan | undefined; defaults?: object | undefined }[] =
    [];
  const link = await openRunnerCoreLink(
    {
      runtimeSettings: createRunnerRuntimeSettingsTestDouble({
        runtimeProfiles: createTestRuntimeProfileService({
          profiles: [codexWork],
          secrets: { "codex-work": { API_KEY: "old" } },
        }),
        runnerSettings: {
          commitSettings: ({ plan, defaults }) =>
            Effect.sync(() => {
              saved.push({ plan, defaults });
              return { moved: false };
            }),
        },
        ...overrides,
      }),
      store: createRunnerStoreTestPorts(),
    },
    undefined,
    serverRequests,
    onHostEvent && { onHostEvent },
  );
  links.push(link);
  return {
    profiles: createRemoteRuntimeProfileSettings(link.runner),
    runnerSettings: createRemoteRunnerSettings(link.runner),
    usage: createRemoteUsage(link.runner),
    saved,
  };
};

describe("remote runtime profile settings", () => {
  test("plans on the runner without secrets and commits the edit again", async () => {
    const { profiles, runnerSettings, saved } = await openRemoteRuntimeSettings();
    const patch = {
      update: [
        {
          id: "codex-work",
          environment: [{ name: "API_KEY", secret: true as const, value: "new" }],
        },
      ],
    };

    const plan = await run(profiles.planPatch({ patch }));
    expect(plan.secretChangedProfileIds).toEqual(new Set(["codex-work"]));
    expect(plan.changed).toBe(true);
    // The plan has no secret value, and the runner keeps nothing of it.
    expect(JSON.stringify(plan)).not.toContain('"new"');
    expect(saved).toEqual([]);

    const defaults = { codex: { enabled: true, executablePath: "/bin/codex" } };
    expect(
      await run(
        runnerSettings.commitReviewed({
          profileEdit: {
            patch,
            createdProfileIds: plan.createdProfileIds,
            reviewedProfiles: plan.currentProfiles,
          },
          defaults,
          checkouts: [],
        }),
      ),
    ).toEqual({ moved: false });
    expect(saved).toEqual([
      {
        plan: {
          create: [],
          update: [{ ...codexWork, environment: [{ name: "API_KEY", secret: true }] }],
          remove: [],
        },
        defaults,
      },
    ]);
  });
});

describe("settings save over the runner link", () => {
  const workspace = repoConfigFixture({
    workspaceId: "one",
    checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repos/one", worktreeBasePath: "/w" },
  });

  /**
   * Saves a profile change and a checkout change. The profiles and the checkouts go over the link
   * to the runner store. `order` gets each write in turn.
   */
  const saveWithRunner = async () => {
    const order: string[] = [];
    const { profiles, runnerSettings } = await openRemoteRuntimeSettings({
      runnerSettings: {
        commitSettings: ({ checkouts }) =>
          Effect.sync(() => {
            order.push(`runner settings: ${checkouts.length} checkout`);
            return { moved: false };
          }),
      },
    });
    const current = createDefaultGlobalConfig();
    const settingsConfig = {
      ...createSettingsConfigTestDouble({ readConfig: () => Effect.succeed(current) }),
      applyConfigChange: () =>
        Effect.sync(() => {
          order.push("server settings");
          return { shared: "saved" as const, preferences: "saved" as const, config: current };
        }),
    };
    const edits = settingsSnapshotSaveInputSchema.parse({
      global: { runtimeProfiles: { update: [{ id: "codex-work", executablePath: "/bin/v2" }] } },
      workspaces: {
        one: {
          checkout: {
            runnerId: TEST_RUNNER_ID,
            expectedRepoPath: "/repos/one",
            worktreeBasePath: { type: "set", value: "/w" },
          },
        },
      },
    });
    const profileEdit = { patch: edits.global?.runtimeProfiles };
    const profilePlan = await run(profiles.planPatch(profileEdit));
    const saved = await run(
      Effect.result(
        saveSettingsSnapshotWith(
          settingsConfig,
          {
            runnerId: TEST_RUNNER_ID,
            runnerSettings: {
              readValues: () =>
                Effect.succeed({
                  runnerId: TEST_RUNNER_ID,
                  checkouts: new Map(),
                  runtimes: new Map(),
                }),
              commitReviewed: runnerSettings.commitReviewed,
            },
          },
          testWorkflowSettings(),
          {
            edits,
            current,
            next: { ...current, workspaces: { one: workspace } },
            profilePlan,
            runnerCommit: {
              profileEdit: {
                ...profileEdit,
                createdProfileIds: profilePlan.createdProfileIds,
                reviewedProfiles: profilePlan.currentProfiles,
              },
              defaults: {},
              checkouts: [{ workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: "/w" }],
            },
          },
          (write: Effect.Effect<SettingsWriteResult, WorkspaceSettingsError>) => write,
        ),
      ),
    );
    return { order, saved };
  };

  test("saves the runner part first", async () => {
    const { order, saved } = await saveWithRunner();

    expect(saved._tag).toBe("Success");
    expect(order).toEqual(["runner settings: 1 checkout", "server settings"]);
  });
});

describe("remote Usage index", () => {
  const source: UsageSourceLocation = {
    id: "codex-1",
    runtimeKind: "codex",
    runtimeProfileNames: ["Codex Work"],
    sessionDirectories: ["/home/.codex/sessions"],
  };

  test("resolves public sources and sends progress to the server", async () => {
    const events: HostEventEnvelope[] = [];
    const { usage } = await openRemoteRuntimeSettings(
      {
        createUsageIndex: (onProgress) =>
          createUsageIndexTestDouble({
            resolveSources: () =>
              Effect.sync(() => {
                onProgress({
                  phase: "reading",
                  first: true,
                  summarized: 0,
                  startedAt: "2026-12-10T08:00:00.000Z",
                  runtimes: [],
                });
                return [source];
              }),
          }),
      },
      {},
      (envelope) => events.push(envelope),
    );

    expect(await run(usage.resolveSources([codexWork]))).toEqual([
      { id: "codex-1", runtimeKind: "codex", runtimeProfileNames: ["Codex Work"] },
    ]);
    expect(events.map((event) => event.channel)).toEqual(["openducktor://usage-index-progress"]);
  });

  test("sets committed sources only for the latest profile commit of the server", async () => {
    const enabled: (readonly string[] | undefined)[] = [];
    let latest = 2;
    const { usage } = await openRemoteRuntimeSettings(
      {
        createUsageIndex: () =>
          createUsageIndexTestDouble({
            resolveSources: () => Effect.succeed([source]),
            setEnabledRuntimes: (_runtimes, sourceIds) =>
              Effect.sync(() => void enabled.push(sourceIds)),
          }),
      },
      { "usage.profileCommitSeqRead": () => Effect.sync(() => ({ commitSeq: latest })) },
    );

    await run(usage.syncCommittedProfiles([codexWork], 1));
    expect(enabled).toEqual([]);
    await run(usage.syncCommittedProfiles([codexWork], 2));
    expect(enabled).toEqual([["codex-1"]]);
    latest = 3;
    await run(usage.syncCommittedProfiles([codexWork], 2));
    expect(enabled).toHaveLength(1);
  });
});

describe("relayed runtime settings commands", () => {
  /** A server router that relays the runtime settings commands to a runner with this index. */
  const openRelay = async (sources: readonly UsageSourceLocation[]) => {
    const link = await openRunnerCoreLink({
      runtimeSettings: createRunnerRuntimeSettingsTestDouble({
        runtimeProfiles: createTestRuntimeProfileService({ profiles: [codexWork] }),
        createUsageIndex: () =>
          createUsageIndexTestDouble({
            beginReadScope: () => ({
              syncEnabledRuntimes: () => Effect.void,
              read: () => Effect.die(new Error("A Usage read is not expected in this test.")),
            }),
            resolveSources: () => Effect.succeed(sources),
          }),
      }),
    });
    links.push(link);
    const server = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createRunnerCommandRelay(link, RELAYED_RUNNER_COMMANDS),
    });
    return (args: { runtime: RuntimeKind | null; usageSourceId?: string }) =>
      invokeHostCommand(server, "usage_report_read", {
        runnerId: TEST_RUNNER_ID,
        range: { kind: "last_7_days" },
        ...args,
      });
  };

  test("reads the Usage report on the runner", async () => {
    const read = await openRelay([]);

    const report = await run(read({ runtime: null }));

    expect(report).toMatchObject({ sources: [], byRuntime: [], granularity: "day" });
  });
});
