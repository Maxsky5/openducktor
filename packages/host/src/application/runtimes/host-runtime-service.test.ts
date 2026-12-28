import { describe, expect, test } from "bun:test";
import {
  type AgentSessionLiveSnapshot,
  applyGlobalSettingsPatch,
  defaultRuntimeProfileId,
  type GlobalConfig,
  globalConfigSchema,
  type RuntimeProfileSettings,
  settingsSnapshotSaveInputSchema,
  type SettingsSnapshotSaveInput,
  type RuntimeKind,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import {
  createRuntimeAdmissionGate,
  createRuntimeOrchestrator,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../effect/host-errors";
import { runtimeProfileRemovedError } from "./runtime-orchestration-errors";
import {
  createTestRuntimeDrivers,
  testRuntimeHandle,
} from "../../test-support/runtime-orchestrator-test-support";
import { defaultRuntimeProfilesFromAgentRuntimes } from "../../test-support/runtime-profile-test-support";
import { createSettingsConfigTestDouble } from "../../test-support/service-test-doubles";
import {
  createLiveSessionInventory,
  createRuntimeAdmissionPort,
  createRuntimeRegistryPort,
  createRuntimeSettingsSource,
} from "./host-runtime-ports";
import {
  createHostRuntimeSettingsService,
  createRunnerRuntimeService,
  createRuntimeSettingsChanges,
} from "./host-runtime-service";
import { createSerialLane } from "../../effect/serial-gate";
import {
  stripStoredRuntimeProfile,
  type StoredRuntimeProfile,
} from "../../ports/runtime-profile-store-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { serviceOnTestRunner } from "../../test-support/test-runner";

const repoPath = "/repos/alpha";

const configWith = (
  runtimes: Partial<Record<RuntimeKind, { enabled: boolean; executablePath: string }>>,
): GlobalConfig =>
  globalConfigSchema.parse({
    version: 4,
    agentRuntimes: {
      opencode: { enabled: false, executablePath: "" },
      claude: { enabled: false, executablePath: "" },
      ...runtimes,
    },
    workspaces: {
      alpha: repoConfigFixture({
        workspaceId: "alpha",
        workspaceName: "Alpha",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
      }),
    },
  });

const snapshot = (
  externalSessionId: string,
  activity: AgentSessionLiveSnapshot["activity"],
): AgentSessionLiveSnapshot => ({
  ref: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "alpha",
    runtimeKind: "opencode",
    workingDirectory: `${repoPath}/wt`,
    externalSessionId,
  },
  activity,
  title: `Session ${externalSessionId}`,
  startedAt: "2026-10-03T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
});

const storedProfile = (
  overrides: Partial<StoredRuntimeProfile> & {
    id: string;
    runtimeKind: RuntimeKind;
    name: string;
    enabled: boolean;
    executablePath: string;
  },
): StoredRuntimeProfile => ({
  loginFolder: null,
  arguments: [],
  environment: [],
  createdAt: 0,
  removedAt: null,
  removed: false,
  ...overrides,
});

const applyEditsToProfiles = (
  base: StoredRuntimeProfile[],
  nextGlobal: GlobalConfig,
  edits: SettingsSnapshotSaveInput,
): StoredRuntimeProfile[] =>
  base.map((profile) => {
    const update = edits.global?.runtimeProfiles?.update?.find((entry) => entry.id === profile.id);
    if (update) {
      return {
        ...profile,
        name: update.name ?? profile.name,
        enabled: update.enabled ?? profile.enabled,
        executablePath: update.executablePath ?? profile.executablePath,
        loginFolder: update.loginFolder !== undefined ? update.loginFolder : profile.loginFolder,
      };
    }
    if (profile.id === profile.runtimeKind) {
      const runtime = nextGlobal.agentRuntimes[profile.runtimeKind];
      return { ...profile, enabled: runtime.enabled, executablePath: runtime.executablePath };
    }
    return profile;
  });

const createHarness = (
  initialConfig: GlobalConfig,
  options?: {
    profiles?: StoredRuntimeProfile[];
    onProfilesCommitted?: (
      profiles: readonly RuntimeProfileSettings[],
      commitSeq: number,
    ) => Effect.Effect<void, HostOperationError>;
  },
) => {
  let config: GlobalConfig | null = initialConfig;
  let profiles: StoredRuntimeProfile[] =
    options?.profiles?.map((profile) => ({ ...profile })) ??
    defaultRuntimeProfilesFromAgentRuntimes(initialConfig.agentRuntimes).map((profile) => ({
      ...profile,
      createdAt: 0,
      removedAt: null,
      removed: false,
    }));
  let writeFailure: HostOperationError | null = null;
  let preferenceFailure: string | null = null;
  const writes: GlobalConfig[] = [];
  const events: string[] = [];
  let starts = 0;
  const sessions = new Map<RuntimeKind, AgentSessionLiveSnapshot[]>();
  const failingStarts = new Set<RuntimeKind>();
  const missingExecutables = new Set<string>();
  const writeLane = createSerialLane();
  const drivers = createTestRuntimeDrivers(
    (kind) =>
      Effect.suspend(() => {
        if (failingStarts.has(kind)) {
          return Effect.fail(
            new HostOperationError({ operation: "test.start", message: "missing executable" }),
          );
        }
        const runtimeId = `${kind}-${++starts}`;
        events.push(`start:${runtimeId}`);
        return Effect.succeed(testRuntimeHandle(kind, runtimeId, events));
      }),
    {
      validateExecutable: (profile) =>
        missingExecutables.has(profile.executablePath)
          ? Effect.fail(
              new HostValidationError({
                field: "executablePath",
                message: `${profile.executablePath} does not exist.`,
              }),
            )
          : Effect.void,
    },
  );
  const missingConfigError = () =>
    new HostOperationError({
      operation: "hostSettings.read",
      message:
        "Host database settings are not initialized. Restart the host and complete database migration.",
    });
  const runtimeProfileService = {
    getProfile: (profileId: string) =>
      Effect.sync(() => profiles.find((profile) => profile.id === profileId) ?? null),
    requireProfileForKind: (
      kind: RuntimeKind,
      runtimeProfileId?: string,
      options?: { readonly rejectRemoved?: boolean | undefined; readonly operation?: string },
    ) =>
      Effect.gen(function* () {
        const profileId = runtimeProfileId ?? defaultRuntimeProfileId(kind);
        if (runtimeProfileId === undefined) return { profileId, profile: null };
        const profile = profiles.find((entry) => entry.id === profileId) ?? null;
        if (profile) {
          const mismatch = checkRuntimeProfileKindMatch(profile, kind);
          if (mismatch) return yield* mismatch;
          if (options?.rejectRemoved && profile.removed) {
            return yield* runtimeProfileRemovedError({
              operation: options.operation ?? "runtime.requireReady",
              runtimeKind: profile.runtimeKind,
              runtimeProfileId: profile.id,
              profileName: profile.name,
            });
          }
        }
        return { profileId, profile };
      }),
    listRemovedSummaries: () =>
      Effect.sync(() =>
        profiles
          .filter((profile) => profile.removed)
          .map(({ id, runtimeKind, name }) => ({ id, runtimeKind, name })),
      ),
    listActiveProfiles: () =>
      Effect.suspend(() => {
        if (!config) return Effect.fail(missingConfigError());
        return Effect.succeed(
          profiles
            .filter((profile) => !profile.removed)
            .map((profile) => ({ ...stripStoredRuntimeProfile(profile) })),
        );
      }),
  };
  const settingsConfig = createSettingsConfigTestDouble({
    readConfig: () => (config ? Effect.succeed(config) : Effect.fail(missingConfigError())),
  });
  const gate = createRuntimeAdmissionGate();
  const orchestrator = createRuntimeOrchestrator({
    drivers,
    settings: createRuntimeSettingsSource(settingsConfig, runtimeProfileService),
    liveSessions: createLiveSessionInventory({
      listRuntimeSessions: (kind) =>
        Effect.sync(() => [...sessions].find(([candidate]) => candidate === kind)?.[1] ?? []),
    }),
    observer: { statusChanged: () => {}, backgroundFailure: () => {} },
    admission: gate,
  });
  const registry = createRuntimeRegistryPort(orchestrator);
  const admission = createRuntimeAdmissionPort(gate);
  const workspaces: WorkspaceRecord[] = [];
  const prepare = (edits: SettingsSnapshotSaveInput) => {
    const current = config ?? initialConfig;
    const currentProfiles = profiles
      .filter((profile) => !profile.removed)
      .map((profile) => ({ ...profile }));
    const next = applyGlobalSettingsPatch(current, edits.global, "request");
    const nextProfiles = applyEditsToProfiles(currentProfiles, next, edits);
    return {
      current,
      edits,
      next,
      runnerCommit: null,
      profilePlan: {
        currentProfiles,
        nextProfiles,
        changed: false,
        createdProfileIds: [],
        secretChangedProfileIds: new Set<string>(),
        removedProfiles: [],
        loginFolderChangedProfiles: [],
        defaultProfileMirrors: {},
      },
    };
  };
  const settingsService = serviceOnTestRunner(
    createHostRuntimeSettingsService({
      settingsChanges: createRuntimeSettingsChanges(orchestrator),
      profileSessions: { countSavedSessions: () => Effect.succeed({}) },
      onProfilesCommitted: options?.onProfilesCommitted,
      settingsService: {
        prepareSettingsSnapshot: (next) => Effect.sync(() => prepare(next)),
        saveSettingsSnapshotWith: (prepared, commit) =>
          writeLane.run(
            commit(
              Effect.suspend(() => {
                if (writeFailure) return Effect.fail(writeFailure);
                return Effect.sync(() => {
                  const nextConfig = applyGlobalSettingsPatch(
                    config ?? initialConfig,
                    prepared.edits.global,
                    "request",
                  );
                  writes.push(nextConfig);
                  config = nextConfig;
                  profiles = applyEditsToProfiles(profiles, nextConfig, prepared.edits);
                  return {
                    workspaces,
                    shared: "saved" as const,
                    preferences: preferenceFailure
                      ? { message: preferenceFailure }
                      : ("unchanged" as const),
                    agentRuntimes: nextConfig.agentRuntimes,
                  };
                });
              }),
            ),
          ),
      },
    }),
  );
  const service = {
    ...createRunnerRuntimeService({
      hostInstanceId: "host-1",
      orchestrator,
      runtimeProfileService,
    }),
    ...settingsService,
  };
  return {
    service,
    failPreferences: (message: string) => {
      preferenceFailure = message;
    },
    orchestrator,
    registry,
    admission,
    events,
    writes,
    sessions,
    failingStarts,
    missingExecutables,
    clearConfig: () => {
      config = null;
    },
    setWriteFailure: (failure: HostOperationError) => {
      writeFailure = failure;
    },
  };
};

const waitForState = async (
  registry: ReturnType<typeof createHarness>["registry"],
  profileId: string,
  state: string,
) => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const status = await Effect.runPromise(registry.status(profileId));
    if (status?.state === state) return status;
    await Effect.runPromise(Effect.sleep("1 millis"));
  }
  throw new Error(`Runtime ${profileId} did not reach ${state}.`);
};

const saveInput = (agentRuntimes: GlobalConfig["agentRuntimes"]) =>
  settingsSnapshotSaveInputSchema.parse({ global: { agentRuntimes } });

describe("host runtime service", () => {
  test("starts enabled kinds at host startup and leaves disabled kinds stopped", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );

    await Effect.runPromise(harness.service.initialize());

    await waitForState(harness.registry, "opencode", "ready");
    const snapshot = await Effect.runPromise(harness.service.snapshot());
    expect(snapshot.hostInstanceId).toBe("host-1");
    expect(snapshot.runtimes.map((status) => [status.kind, status.state])).toEqual([
      ["opencode", "ready"],
      ["codex", "disabled"],
      ["claude", "disabled"],
      ["antigravity", "disabled"],
    ]);
    expect(harness.events).toEqual(["start:opencode-1"]);
  });

  test("records missing runtime settings as an error for every kind", async () => {
    const harness = createHarness(configWith({}));
    harness.clearConfig();

    await Effect.runPromise(harness.service.initialize());

    const snapshot = await Effect.runPromise(harness.service.snapshot());
    expect(snapshot.runtimes.map((status) => status.state)).toEqual([
      "error",
      "error",
      "error",
      "error",
    ]);
    expect(harness.events).toEqual([]);
    for (const status of snapshot.runtimes) {
      expect(status.failure?.message).toEndWith(
        "Host database settings are not initialized. Restart the host and complete database migration.",
      );
    }
  });

  test("restart groups live sessions by workspace and replaces the runtime after review", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");
    harness.sessions.set("opencode", [snapshot("s1", "running"), snapshot("s2", "idle")]);

    const impact = await Effect.runPromise(harness.service.restartImpact("opencode"));
    expect(impact.kinds).toEqual([
      {
        kind: "opencode",
        runtimeProfileId: "opencode",
        runtimeId: "opencode-1",
        effect: "restart",
        oldExecutablePath: null,
        newExecutablePath: "opencode",
      },
    ]);
    expect(impact.workspaces).toHaveLength(1);
    expect(impact.workspaces[0]).toMatchObject({ workspaceId: "alpha", workspaceName: "Alpha" });
    expect(impact.workspaces[0]?.sessions.map((session) => session.ref.externalSessionId)).toEqual([
      "s1",
      "s2",
    ]);

    const result = await Effect.runPromise(
      harness.service.restart("opencode", impact.confirmation),
    );
    expect(result).toMatchObject({ type: "completed", status: { runtimeId: "opencode-2" } });
    expect(harness.events).toEqual(["start:opencode-1", "stop:opencode-1", "start:opencode-2"]);
  });

  test("rejects a control with a host resource error while a lifecycle action holds the kind", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");

    const failure = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(["opencode"], () =>
        Effect.flip(harness.admission.admit("opencode", Effect.succeed("ok"))),
      ),
    );

    expect(failure).toBeInstanceOf(HostResourceError);
    expect(failure).toMatchObject({
      resource: "agent_runtime",
      operation: "runtime.admit",
      details: { runtimeKind: "opencode", state: "ready" },
    });
  });

  test("a disable that stops live sessions needs a confirmation before settings are written", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");
    harness.sessions.set("opencode", [snapshot("s1", "idle")]);
    const disabled = configWith({}).agentRuntimes;

    const unconfirmed = await Effect.runPromise(
      harness.service.saveSettings({ snapshot: saveInput(disabled) }),
    );
    expect(unconfirmed.type).toBe("runtime_impact_changed");
    expect(harness.writes).toHaveLength(0);
    expect(harness.events).toEqual(["start:opencode-1"]);

    if (unconfirmed.type !== "runtime_impact_changed") throw new Error("expected impact");
    const saved = await Effect.runPromise(
      harness.service.saveSettings({
        snapshot: saveInput(disabled),
        runtimeConfirmation: unconfirmed.impact.confirmation,
      }),
    );
    expect(saved).toMatchObject({
      type: "saved",
      runtimeApplications: [{ kind: "opencode", effect: "stop", outcome: "applied" }],
    });
    expect(harness.writes).toHaveLength(1);
    expect(harness.events).toEqual(["start:opencode-1", "stop:opencode-1"]);
    await expect(Effect.runPromise(harness.registry.status("opencode"))).resolves.toMatchObject({
      state: "disabled",
      enabled: false,
    });
  });

  test("applies each changed kind independently and reports failures after the write", async () => {
    const harness = createHarness(configWith({}));
    await Effect.runPromise(harness.service.initialize());
    harness.failingStarts.add("claude");

    const saved = await Effect.runPromise(
      harness.service.saveSettings({
        snapshot: saveInput(
          configWith({
            opencode: { enabled: true, executablePath: "opencode" },
            claude: { enabled: true, executablePath: "claude" },
          }).agentRuntimes,
        ),
      }),
    );

    expect(saved.type).toBe("saved");
    if (saved.type !== "saved") throw new Error("expected saved");
    expect(saved.runtimeApplications).toEqual([
      {
        kind: "opencode",
        runtimeProfileId: "opencode",
        effect: "start",
        outcome: "applied",
        message: null,
      },
      expect.objectContaining({
        kind: "claude",
        runtimeProfileId: "claude",
        effect: "start",
        outcome: "failed",
      }),
    ]);
    expect(harness.writes).toHaveLength(1);
    await expect(Effect.runPromise(harness.registry.status("opencode"))).resolves.toMatchObject({
      state: "ready",
    });
  });

  test("a path change of a disabled kind is saved without a start", async () => {
    const harness = createHarness(configWith({}));
    await Effect.runPromise(harness.service.initialize());

    const preview = configWith({ claude: { enabled: false, executablePath: "/opt/claude" } });
    const saved = await Effect.runPromise(
      harness.service.saveSettings({ snapshot: saveInput(preview.agentRuntimes) }),
    );

    expect(saved).toMatchObject({ type: "saved", runtimeApplications: [] });
    expect(harness.events).toEqual([]);
    await expect(Effect.runPromise(harness.registry.status("claude"))).resolves.toMatchObject({
      state: "disabled",
      configuredExecutablePath: "/opt/claude",
    });
  });

  test("an invalid replacement executable fails the save before any write or stop", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");
    harness.missingExecutables.add("/missing/opencode");

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.service.saveSettings({
          snapshot: saveInput(
            configWith({ opencode: { enabled: true, executablePath: "/missing/opencode" } })
              .agentRuntimes,
          ),
        }),
      ),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toBe(
      'Cannot use /missing/opencode for runtime profile "OpenCode" (OpenCode): /missing/opencode does not exist. Fix the executable path, then save again.',
    );
    expect(harness.writes).toEqual([]);
    expect(harness.events).toEqual(["start:opencode-1"]);
    await expect(
      Effect.runPromise(harness.registry.requireReady("opencode")),
    ).resolves.toMatchObject({ runtimeId: "opencode-1" });
  });

  test("applies committed runtime settings when the preference write fails", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");
    harness.failPreferences("Preferences are read-only.");
    const result = await Effect.runPromise(
      harness.service.saveSettings({
        snapshot: saveInput(
          configWith({ opencode: { enabled: false, executablePath: "opencode" } }).agentRuntimes,
        ),
      }),
    );
    expect(result).toMatchObject({
      type: "partial",
      shared: "saved",
      preferences: { message: "Preferences are read-only." },
      runtimeApplications: [{ kind: "opencode", effect: "stop", outcome: "applied" }],
    });
    expect(harness.writes).toHaveLength(1);
    expect(harness.events).toContain("stop:opencode-1");
  });

  test("a failed settings write never stops a runtime", async () => {
    const harness = createHarness(
      configWith({ opencode: { enabled: true, executablePath: "opencode" } }),
    );
    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "opencode", "ready");
    harness.setWriteFailure(
      new HostOperationError({ operation: "test.write", message: "disk full" }),
    );

    await expect(
      Effect.runPromise(
        harness.service.saveSettings({ snapshot: saveInput(configWith({}).agentRuntimes) }),
      ),
    ).rejects.toThrow("disk full");

    expect(harness.events).toEqual(["start:opencode-1"]);
    await expect(Effect.runPromise(harness.registry.status("opencode"))).resolves.toMatchObject({
      state: "ready",
    });
  });

  test("gates stale onProfilesCommitted callbacks, forwards refresh errors, and releases lifecycle reservation first", async () => {
    const firstCommitStarted = Promise.withResolvers<void>();
    const releaseFirstCommit = Promise.withResolvers<void>();
    let commitCall = 0;
    let refreshFailure: HostOperationError | null = null;
    const appliedEnabledIds: string[][] = [];
    const harness = createHarness(
      configWith({
        opencode: { enabled: true, executablePath: "/bin/opencode" },
        claude: { enabled: true, executablePath: "/bin/claude" },
      }),
      {
        profiles: [
          storedProfile({
            id: "opencode",
            runtimeKind: "opencode",
            name: "OpenCode",
            enabled: true,
            executablePath: "/bin/opencode",
          }),
          storedProfile({
            id: "claude",
            runtimeKind: "claude",
            name: "Claude",
            enabled: true,
            executablePath: "/bin/claude",
          }),
          storedProfile({
            id: "codex-work",
            runtimeKind: "codex",
            name: "Codex Work",
            enabled: true,
            executablePath: "/bin/codex-v1",
            loginFolder: "/tmp/codex-work",
          }),
        ],
        onProfilesCommitted: (committedProfiles, commitSeq) =>
          refreshFailure
            ? Effect.fail(refreshFailure)
            : Effect.promise(async () => {
                if (++commitCall === 1) {
                  firstCommitStarted.resolve();
                  await releaseFirstCommit.promise;
                }
                if (commitSeq === harness.service.latestProfileCommitSeq(TEST_RUNNER_ID)) {
                  appliedEnabledIds.push(
                    committedProfiles
                      .filter((profile) => profile.enabled)
                      .map((profile) => profile.id),
                  );
                }
              }),
      },
    );

    await Effect.runPromise(harness.service.initialize());
    await waitForState(harness.registry, "codex-work", "ready");
    const beforeReplace = await Effect.runPromise(
      harness.service.requireRuntime("codex", "codex-work"),
    );

    // Save 1 replaces codex-work and stalls in onProfilesCommitted; the replacement must already
    // be usable while the callback waits, and Save 2 supersedes Save 1's stale callback.
    const firstSave = Effect.runPromise(
      harness.service.saveSettings({
        snapshot: settingsSnapshotSaveInputSchema.parse({
          global: {
            runtimeProfiles: {
              update: [{ id: "codex-work", executablePath: "/bin/codex-v2" }],
            },
          },
        }),
      }),
    );
    await firstCommitStarted.promise;
    const replaced = await Effect.runPromise(harness.service.requireRuntime("codex", "codex-work"));
    expect(replaced.runtimeId).not.toBe(beforeReplace.runtimeId);

    const secondSave = await Effect.runPromise(
      harness.service.saveSettings({
        snapshot: settingsSnapshotSaveInputSchema.parse({
          global: { agentRuntimes: { opencode: { enabled: false } } },
        }),
      }),
    );
    expect(secondSave.type).toBe("saved");
    releaseFirstCommit.resolve();
    expect((await firstSave).type).toBe("saved");
    expect(appliedEnabledIds).toEqual([["claude", "codex-work"]]);

    // When the Usage refresh fails, confirmed runtime stops still apply alongside usageRefreshError.
    refreshFailure = new HostOperationError({
      operation: "usage.syncCommittedProfiles",
      message: "SQLite busy reading committed profiles.",
    });
    const failedRefresh = await Effect.runPromise(
      harness.service.saveSettings({
        snapshot: settingsSnapshotSaveInputSchema.parse({
          global: { runtimeProfiles: { update: [{ id: "codex-work", enabled: false }] } },
        }),
      }),
    );
    expect(failedRefresh).toMatchObject({
      type: "saved",
      runtimeApplications: [
        { kind: "codex", runtimeProfileId: "codex-work", effect: "stop", outcome: "applied" },
      ],
      usageRefreshError: "SQLite busy reading committed profiles.",
    });
    expect(appliedEnabledIds).toEqual([["claude", "codex-work"]]);
  });

  test("enriches removed profile errors with saved name and rejects cross-harness profile mismatches", async () => {
    const harness = createHarness(configWith({}), {
      profiles: [
        storedProfile({
          id: "p_removed_1",
          runtimeKind: "claude",
          name: "Work Claude",
          enabled: false,
          executablePath: "",
          removed: true,
          removedAt: 2,
        }),
      ],
    });

    const removedFailure = await Effect.runPromise(
      Effect.flip(harness.service.requireRuntime("claude", "p_removed_1")),
    );
    expect(removedFailure._tag).toBe("HostResourceError");
    if (removedFailure._tag === "HostResourceError") {
      expect(removedFailure.details).toMatchObject({
        runtimeKind: "claude",
        runtimeProfileId: "p_removed_1",
        state: "removed",
      });
    }
    expect(removedFailure.message).toContain("Work Claude");
    expect(removedFailure.message).toContain("(Claude)");
    expect(removedFailure.message).not.toContain("p_removed_1");

    const mismatchFailure = await Effect.runPromise(
      Effect.flip(harness.service.requireRuntime("codex", "p_removed_1")),
    );
    expect(mismatchFailure._tag).toBe("HostValidationError");
    expect(mismatchFailure.message).toContain("belongs to claude, not codex");
  });
});
