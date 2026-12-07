import { describe, expect, test } from "bun:test";
import {
  type AgentSessionLiveSnapshot,
  knownRuntimeKindValues,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Data, Deferred, Effect, Fiber } from "effect";
import { RuntimeSettingsError, RuntimeUnavailableError } from "../errors";
import { planSettingsChange } from "../domain/runtime-lifecycle-plan";
import type { RuntimeDriver, RuntimeDrivers, RuntimeHandle } from "../ports/runtime-driver";
import type { RuntimeStatusChange } from "../ports/runtime-orchestration-ports";
import { createRuntimeAdmissionGate, type RuntimeAdmissionGate } from "./runtime-admission-gate";
import { createRuntimeOrchestrator } from "./runtime-orchestrator";

class TestError extends Data.TaggedError("TestError")<{ readonly message: string }> {}

const profilesWith = (
  enabled: Partial<Record<RuntimeKind, string>>,
  extra: RuntimeProfileSettings[] = [],
): RuntimeProfileSettings[] => [
  ...knownRuntimeKindValues.map((kind): RuntimeProfileSettings => ({
    id: kind,
    runtimeKind: kind,
    name: RUNTIME_DESCRIPTORS_BY_KIND[kind].label,
    enabled: kind in enabled,
    executablePath: enabled[kind] ?? "",
    loginFolder: null,
    arguments: [],
    environment: [],
  })),
  ...extra,
];

const session = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref: {
    repoPath: "/repos/alpha",
    runtimeKind: "opencode",
    workingDirectory: "/repos/alpha",
    externalSessionId,
  },
  activity: "running",
  title: `Session ${externalSessionId}`,
  startedAt: "2026-10-03T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

const createHarness = (
  saved: RuntimeProfileSettings[],
  options?: { admission?: RuntimeAdmissionGate },
) => {
  let profiles: RuntimeProfileSettings[] | TestError = saved;
  const events: string[] = [];
  const failures: string[] = [];
  const changes: RuntimeStatusChange[] = [];
  const sessions: AgentSessionLiveSnapshot[] = [];
  const invalidExecutables = new Set<string>();
  const stopFailures = new Map<RuntimeProfileId, string>();
  const ready = new Map<RuntimeProfileId, PromiseWithResolvers<void>>();
  const ensureReadyPromise = (profileId: RuntimeProfileId) => {
    let entry = ready.get(profileId);
    if (!entry) {
      entry = Promise.withResolvers<void>();
      ready.set(profileId, entry);
    }
    return entry;
  };
  let starts = 0;
  const driverFor = (kind: RuntimeKind): RuntimeDriver<TestError> => ({
    descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
    start: (context) =>
      Effect.sync((): RuntimeHandle => {
        const runtimeId = `${context.profile.id}-${++starts}`;
        events.push(`start:${runtimeId}`);
        return {
          runtime: {
            kind,
            runtimeProfileId: context.profile.id,
            runtimeId,
            runtimeRoute: { type: "host_service", identity: runtimeId },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
          },
          configuredExecutablePath: context.configuredExecutablePath,
          effectiveExecutablePath: `/bin/${kind}`,
          stop: () =>
            Effect.suspend(() => {
              const failure = stopFailures.get(context.profile.id);
              if (failure) {
                return Effect.fail(new TestError({ message: failure }));
              }
              events.push(`stop:${runtimeId}`);
              return Effect.void;
            }),
        };
      }),
    probeVersion: () => Effect.succeed("1.0.0"),
    validateExecutable: (profile) =>
      invalidExecutables.has(profile.executablePath)
        ? Effect.fail(new TestError({ message: `${profile.executablePath} does not exist.` }))
        : Effect.void,
    stopSession: () => Effect.void,
    probeSession: () => Effect.succeed({ supported: true, hasLiveSession: true }),
  });
  const drivers: RuntimeDrivers<TestError> = {
    opencode: driverFor("opencode"),
    codex: driverFor("codex"),
    claude: driverFor("claude"),
    antigravity: driverFor("antigravity"),
  };
  const orchestratorInput: Parameters<typeof createRuntimeOrchestrator<TestError>>[0] = {
    drivers,
    settings: {
      readRuntimeProfiles: () =>
        Effect.suspend(() =>
          profiles instanceof TestError ? Effect.fail(profiles) : Effect.succeed(profiles),
        ),
      listWorkspaces: () =>
        Effect.succeed([
          { workspaceId: "alpha", workspaceName: "Alpha", repoPath: "/repos/alpha" },
        ]),
    },
    liveSessions: { listAffectedSessions: () => Effect.succeed(sessions) },
    observer: {
      statusChanged: (change) => {
        changes.push(change);
        if (change.status?.state === "ready") ensureReadyPromise(change.runtimeProfileId).resolve();
      },
      backgroundFailure: (message) => failures.push(message),
    },
  };
  if (options?.admission) orchestratorInput.admission = options.admission;
  const orchestrator = createRuntimeOrchestrator(orchestratorInput);
  return {
    orchestrator,
    events,
    failures,
    changes,
    sessions,
    invalidExecutables,
    stopFailures,
    waitForReady: (profileId: RuntimeProfileId) => ensureReadyPromise(profileId).promise,
    setProfiles: (next: RuntimeProfileSettings[]) => {
      profiles = next;
    },
    failSettings: (message: string) => {
      profiles = new TestError({ message });
    },
  };
};

describe("runtime orchestrator", () => {
  test("starts enabled profiles at startup and reports each status change with its previous state", async () => {
    const harness = createHarness(profilesWith({ opencode: "opencode" }));

    await Effect.runPromise(harness.orchestrator.initialize());
    await harness.waitForReady("opencode");

    expect(harness.events).toEqual(["start:opencode-1"]);
    expect(
      harness.changes.map(({ runtimeProfileId, status, previousState }) => [
        runtimeProfileId,
        previousState,
        status?.state,
      ]),
    ).toEqual([
      ["codex", undefined, "disabled"],
      ["claude", undefined, "disabled"],
      ["antigravity", undefined, "disabled"],
      ["opencode", undefined, "starting"],
      ["opencode", "starting", "ready"],
    ]);
  });

  test("records an unreadable settings source as a configuration failure of every kind", async () => {
    const harness = createHarness(profilesWith({}));
    harness.failSettings("The settings file is invalid.");

    await Effect.runPromise(harness.orchestrator.initialize());

    const statuses = await Effect.runPromise(harness.orchestrator.statuses());
    expect(statuses.map((status) => [status.state, status.failure?.phase])).toEqual([
      ["error", "configuration"],
      ["error", "configuration"],
      ["error", "configuration"],
      ["error", "configuration"],
    ]);
  });

  const reviewThenRestart = async (
    before: ReadonlyArray<AgentSessionLiveSnapshot>,
    after: ReadonlyArray<AgentSessionLiveSnapshot>,
  ) => {
    const harness = createHarness(profilesWith({ opencode: "opencode" }));
    await Effect.runPromise(harness.orchestrator.initialize());
    await harness.waitForReady("opencode");
    harness.sessions.push(...before);
    const reviewed = await Effect.runPromise(harness.orchestrator.restartImpact("opencode"));
    harness.sessions.splice(0, harness.sessions.length, ...after);
    const result = await Effect.runPromise(
      harness.orchestrator.restart("opencode", reviewed.confirmation),
    );
    return { harness, reviewed, result };
  };

  const runningTurn = session("s1", { executionEpisodeId: "turn-1" });

  test.each([
    {
      label: "progress in the reviewed turn",
      after: session("s1", { executionEpisodeId: "turn-1", title: "Renamed" }),
    },
    { label: "the reviewed turn finishing", after: session("s1", { activity: "idle" }) },
  ])("restart keeps a confirmation after $label", async ({ after }) => {
    const { harness, result } = await reviewThenRestart([runningTurn], [after]);

    expect(result).toMatchObject({ type: "completed", status: { state: "ready" } });
    expect(harness.events).toEqual(["start:opencode-1", "stop:opencode-1", "start:opencode-2"]);
  });

  test.each([
    { label: "a new running session", before: [], after: session("s1") },
    {
      label: "a reviewed idle session starting a turn",
      before: [session("s1", { activity: "idle" })],
      after: session("s1"),
    },
    {
      label: "a new turn in a reviewed running session",
      before: [runningTurn],
      after: session("s1", { executionEpisodeId: "turn-2" }),
    },
    {
      label: "a new pending approval",
      before: [runningTurn],
      after: session("s1", {
        activity: "waiting_for_permission",
        executionEpisodeId: "turn-1",
        pendingApprovals: [{ requestId: "approval-1", requestType: "runtime_tool", title: "Run" }],
      }),
    },
  ])("restart needs a new review after $label", async ({ before, after }) => {
    const { harness, reviewed, result } = await reviewThenRestart(before, [after]);
    if (result.type !== "impact_changed") throw new Error("The impact must change.");
    expect(result.impact.workspaces[0]?.workspaceName).toBe("Alpha");
    expect(harness.events).toEqual(["start:opencode-1"]);

    // A confirmation is single-use, even when the work returns to the reviewed state.
    harness.sessions.splice(0, harness.sessions.length, ...before);
    const reused = await Effect.runPromise(
      harness.orchestrator.restart("opencode", reviewed.confirmation),
    );
    if (reused.type !== "impact_changed") throw new Error("A used confirmation must fail.");

    const restarted = await Effect.runPromise(
      harness.orchestrator.restart("opencode", reused.impact.confirmation),
    );
    expect(restarted).toMatchObject({ type: "completed", status: { state: "ready" } });
    expect(harness.events).toEqual(["start:opencode-1", "stop:opencode-1", "start:opencode-2"]);
  });

  test("checks a settings change against its reservation and its executables", async () => {
    const harness = createHarness(profilesWith({}));
    const enable = planSettingsChange(profilesWith({}), profilesWith({ codex: "/bin/codex" }));
    harness.invalidExecutables.add("/bin/codex");

    const outcome = await Effect.runPromise(
      harness.orchestrator.withSettingsChange([], (session) =>
        Effect.flip(session.check(enable, undefined)),
      ),
    );
    expect(outcome).toBeInstanceOf(RuntimeSettingsError);
    expect(outcome.message).toBe(
      "Runtime settings changed while this save was in progress. Save again.",
    );

    const invalid = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(["codex"], (session) =>
        Effect.flip(session.check(enable, undefined)),
      ),
    );
    expect(invalid).toMatchObject({
      field: "runtimeProfiles.codex.executablePath",
      message:
        'Cannot use /bin/codex for runtime profile "Codex" (Codex): /bin/codex does not exist. Fix the executable path, then save again.',
    });

    harness.invalidExecutables.clear();
    const applied = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(["codex"], (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(enable, undefined);
          if (checked.type !== "accepted") throw new Error("Expected an accepted settings change.");
          return yield* checked.apply;
        }),
      ),
    );
    expect(applied).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex",
        effect: "start",
        outcome: "applied",
        message: null,
      },
    ]);
  });

  test("an interrupted settings change releases its reservation", async () => {
    const harness = createHarness(profilesWith({ opencode: "opencode" }));
    const entered = Deferred.makeUnsafe<void>();
    const changing = Effect.runFork(
      harness.orchestrator.withSettingsChange(["opencode", "codex"], () =>
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      ),
    );
    await Effect.runPromise(Deferred.await(entered));
    const reserveAgain = harness.orchestrator.withSettingsChange(["opencode", "codex"], () =>
      Effect.succeed("reserved"),
    );
    await expect(Effect.runPromise(reserveAgain)).rejects.toThrow("already running");

    await Effect.runPromise(Fiber.interrupt(changing));

    await expect(Effect.runPromise(reserveAgain)).resolves.toBe("reserved");
  });

  test("probes a session only through the driver of a ready runtime", async () => {
    const harness = createHarness(profilesWith({ claude: "claude" }));
    const target = {
      runtimeKind: "claude" as const,
      runtimeProfileId: "claude",
      externalSessionId: "s",
      workingDirectory: "/w",
    };

    await expect(Effect.runPromise(harness.orchestrator.probeSession(target))).resolves.toEqual({
      supported: true,
      hasLiveSession: false,
    });
    await Effect.runPromise(harness.orchestrator.initialize());
    await harness.waitForReady("claude");
    await expect(Effect.runPromise(harness.orchestrator.probeSession(target))).resolves.toEqual({
      supported: true,
      hasLiveSession: true,
    });
  });

  test("runs two concurrent profiles of the same harness, updates one, and restarts a named profile", async () => {
    const initial = profilesWith({ codex: "/bin/codex" });
    const harness = createHarness(initial);
    await Effect.runPromise(harness.orchestrator.initialize());
    await harness.waitForReady("codex");

    const workProfile: RuntimeProfileSettings = {
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      enabled: true,
      executablePath: "/bin/codex",
      loginFolder: "/Users/me/.codex-work",
      arguments: [],
      environment: [],
    };
    const withWork = [...initial, workProfile];
    const addWork = planSettingsChange(initial, withWork);

    const added = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(addWork.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(addWork, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted add change.");
          harness.setProfiles(withWork);
          return yield* checked.apply;
        }),
      ),
    );
    expect(added).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex-work",
        effect: "start",
        outcome: "applied",
        message: null,
      },
    ]);

    const entries = await Effect.runPromise(harness.orchestrator.profileEntries());
    const codexEntries = entries.filter((entry) => entry.runtimeKind === "codex");
    expect(
      codexEntries.map((entry) => ({
        id: entry.id,
        name: entry.name,
        state: entry.status?.state,
        runtimeId: entry.status?.runtimeId,
      })),
    ).toEqual([
      { id: "codex", name: "Codex", state: "ready", runtimeId: "codex-1" },
      { id: "codex-work", name: "Work", state: "ready", runtimeId: "codex-work-2" },
    ]);

    await expect(
      Effect.runPromise(harness.orchestrator.admit("codex", Effect.succeed("default-ok"))),
    ).resolves.toBe("default-ok");
    await expect(
      Effect.runPromise(harness.orchestrator.admit("codex-work", Effect.succeed("work-ok"))),
    ).resolves.toBe("work-ok");

    // Updating codex-work replaces only codex-work and leaves default codex running.
    const updatedWork: RuntimeProfileSettings = {
      ...workProfile,
      environment: [{ name: "OPENAI_ORG", secret: false, value: "acme" }],
    };
    const withUpdatedWork = [...initial, updatedWork];
    const updateWork = planSettingsChange(withWork, withUpdatedWork);
    const updated = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(updateWork.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(updateWork, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted update change.");
          harness.setProfiles(withUpdatedWork);
          return yield* checked.apply;
        }),
      ),
    );
    expect(updated).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex-work",
        effect: "replace",
        outcome: "applied",
        message: null,
      },
    ]);

    // Restarting the named profile replaces only codex-work again.
    const impact = await Effect.runPromise(harness.orchestrator.restartImpact("codex-work"));
    const restarted = await Effect.runPromise(
      harness.orchestrator.restart("codex-work", impact.confirmation),
    );
    expect(restarted).toMatchObject({
      type: "completed",
      status: { state: "ready", runtimeId: "codex-work-4" },
    });
    expect((await Effect.runPromise(harness.orchestrator.requireReady("codex"))).runtimeId).toBe(
      "codex-1",
    );
    expect(harness.events).toEqual([
      "start:codex-1",
      "start:codex-work-2",
      "stop:codex-work-2",
      "start:codex-work-3",
      "stop:codex-work-3",
      "start:codex-work-4",
    ]);
  });

  test("reports removed state for requireReady and admit after removing a named profile without leaking unknown gate entries", async () => {
    const admission = createRuntimeAdmissionGate();
    // Probing an unknown ID before orchestrator creation must not insert a stale "starting" entry.
    const preInitUnknown = await Effect.runPromise(
      Effect.flip(admission.admit("codex-never-existed", Effect.succeed("nope"))),
    );
    expect(preInitUnknown).toBeInstanceOf(RuntimeUnavailableError);
    expect(preInitUnknown.state).toBe("starting");

    const workProfile: RuntimeProfileSettings = {
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      enabled: true,
      executablePath: "/bin/codex",
      loginFolder: "/Users/me/.codex-work",
      arguments: [],
      environment: [],
    };
    const initial = profilesWith({ codex: "/bin/codex" }, [workProfile]);
    const harness = createHarness(initial, { admission });
    await Effect.runPromise(harness.orchestrator.initialize());
    await Promise.all([harness.waitForReady("codex"), harness.waitForReady("codex-work")]);

    const expectedNextAction = "Select another runtime profile in Settings > Agent runtimes.";
    const unknownAfterInit = await Effect.runPromise(
      Effect.flip(harness.orchestrator.admit("codex-never-existed", Effect.succeed("nope"))),
    );
    expect(unknownAfterInit).toMatchObject({
      _tag: "RuntimeUnavailableError",
      operation: "admit",
      runtimeProfileId: "codex-never-existed",
      state: "removed",
      nextAction: expectedNextAction,
      message: `Runtime profile "codex-never-existed" is unavailable or has been removed. ${expectedNextAction}`,
    });

    const withoutWork = profilesWith({ codex: "/bin/codex" });
    const removeWork = planSettingsChange(initial, withoutWork);
    const removed = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(removeWork.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(removeWork, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted remove change.");
          harness.setProfiles(withoutWork);
          return yield* checked.apply;
        }),
      ),
    );
    expect(removed).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex-work",
        effect: "stop",
        outcome: "applied",
        message: null,
      },
    ]);

    const entries = await Effect.runPromise(harness.orchestrator.profileEntries());
    const removedEntry = entries.find((entry) => entry.id === "codex-work");
    expect(removedEntry).toMatchObject({
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      removed: true,
      status: null,
    });
    expect(removedEntry?.revision).toBeGreaterThan(0);
    await expect(
      Effect.runPromise(harness.orchestrator.admit("codex", Effect.succeed("still-ready"))),
    ).resolves.toBe("still-ready");

    const expectedRemovedMessage = `Runtime profile "Work" (Codex) was removed. ${expectedNextAction}`;
    const requireReadyFailure = await Effect.runPromise(
      Effect.flip(harness.orchestrator.requireReady("codex-work")),
    );
    expect(requireReadyFailure).toMatchObject({
      _tag: "RuntimeUnavailableError",
      operation: "require_ready",
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      profileName: "Work",
      state: "removed",
      nextAction: expectedNextAction,
      message: expectedRemovedMessage,
    });

    const admitFailure = await Effect.runPromise(
      Effect.flip(harness.orchestrator.admit("codex-work", Effect.succeed("nope"))),
    );
    expect(admitFailure).toMatchObject({
      _tag: "RuntimeUnavailableError",
      operation: "admit",
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      profileName: "Work",
      state: "removed",
      nextAction: expectedNextAction,
      message: expectedRemovedMessage,
    });
  });

  test("allows retrying stop cleanup via restartImpact and restart after a removed profile fails to stop", async () => {
    const workProfile: RuntimeProfileSettings = {
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      enabled: true,
      executablePath: "/bin/codex",
      loginFolder: "/Users/me/.codex-work",
      arguments: [],
      environment: [],
    };
    const initial = profilesWith({ codex: "/bin/codex" }, [workProfile]);
    const harness = createHarness(initial);
    await Effect.runPromise(harness.orchestrator.initialize());
    await Promise.all([harness.waitForReady("codex"), harness.waitForReady("codex-work")]);

    harness.stopFailures.set("codex-work", "permission denied");

    const withoutWork = profilesWith({ codex: "/bin/codex" });
    const removeWork = planSettingsChange(initial, withoutWork);
    const failedRemove = await Effect.runPromise(
      harness.orchestrator.withSettingsChange(removeWork.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(removeWork, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted remove change.");
          harness.setProfiles(withoutWork);
          return yield* checked.apply;
        }),
      ),
    );
    expect(failedRemove).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex-work",
        effect: "stop",
        outcome: "failed",
        message: "Cannot stop the Codex (Work) runtime: permission denied",
      },
    ]);

    const retainedStatus = await Effect.runPromise(harness.orchestrator.status("codex-work"));
    expect(retainedStatus).toMatchObject({
      enabled: false,
      state: "error",
      failure: { phase: "stop" },
    });

    // Clear the stop failure and retry cleanup through restartImpact + restart.
    harness.stopFailures.delete("codex-work");
    const retryImpact = await Effect.runPromise(harness.orchestrator.restartImpact("codex-work"));
    expect(retryImpact.kinds).toEqual([
      {
        kind: "codex",
        runtimeProfileId: "codex-work",
        runtimeId: "codex-work-2",
        effect: "stop",
        oldExecutablePath: null,
        newExecutablePath: null,
      },
    ]);

    const retried = await Effect.runPromise(
      harness.orchestrator.restart("codex-work", retryImpact.confirmation),
    );
    expect(retried).toMatchObject({
      type: "completed",
      status: { state: "disabled", enabled: false, runtimeId: null, failure: null },
    });
    expect(harness.events).toContain("stop:codex-work-2");

    const entries = await Effect.runPromise(harness.orchestrator.profileEntries());
    const removedEntry = entries.find((entry) => entry.id === "codex-work");
    expect(removedEntry).toMatchObject({
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      removed: true,
      status: null,
    });
    expect(removedEntry?.revision).toBeGreaterThan(retainedStatus?.revision ?? 0);

    // Once cleaned up, restartImpact rejects the removed profile as missing.
    const afterCleanup = await Effect.runPromise(
      Effect.flip(harness.orchestrator.restartImpact("codex-work")),
    );
    expect(afterCleanup).toBeInstanceOf(RuntimeSettingsError);
  });

  test("retains cleanup ownership for retry and stopAll when removing a disabled profile whose stop failed", async () => {
    const workProfile: RuntimeProfileSettings = {
      id: "codex-work",
      runtimeKind: "codex",
      name: "Work",
      enabled: true,
      executablePath: "/bin/codex",
      loginFolder: "/Users/me/.codex-work",
      arguments: [],
      environment: [],
    };
    const disabledWork: RuntimeProfileSettings = { ...workProfile, enabled: false };
    const initial = profilesWith({ codex: "/bin/codex" }, [workProfile]);
    const withDisabled = profilesWith({ codex: "/bin/codex" }, [disabledWork]);
    const withoutWork = profilesWith({ codex: "/bin/codex" });

    // 1. Removing after a failed disable keeps the slot retryable via restart.
    const retryHarness = createHarness(initial);
    await Effect.runPromise(retryHarness.orchestrator.initialize());
    await Promise.all([
      retryHarness.waitForReady("codex"),
      retryHarness.waitForReady("codex-work"),
    ]);

    retryHarness.stopFailures.set("codex-work", "permission denied");
    const disablePlan = planSettingsChange(initial, withDisabled);
    const failedDisable = await Effect.runPromise(
      retryHarness.orchestrator.withSettingsChange(disablePlan.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(disablePlan, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted disable change.");
          retryHarness.setProfiles(withDisabled);
          return yield* checked.apply;
        }),
      ),
    );
    expect(failedDisable[0]?.outcome).toBe("failed");

    const removeDisabledPlan = planSettingsChange(withDisabled, withoutWork);
    expect(removeDisabledPlan.lifecycleProfileIds).toEqual([]);
    await Effect.runPromise(
      retryHarness.orchestrator.withSettingsChange(
        removeDisabledPlan.lifecycleProfileIds,
        (session) =>
          Effect.gen(function* () {
            const checked = yield* session.check(removeDisabledPlan, undefined);
            if (checked.type !== "accepted") throw new Error("Expected accepted remove change.");
            retryHarness.setProfiles(withoutWork);
            return yield* checked.apply;
          }),
      ),
    );

    expect(await Effect.runPromise(retryHarness.orchestrator.status("codex-work"))).toMatchObject({
      enabled: false,
      state: "error",
      runtimeId: "codex-work-2",
    });

    retryHarness.stopFailures.delete("codex-work");
    const retryImpact = await Effect.runPromise(
      retryHarness.orchestrator.restartImpact("codex-work"),
    );
    const retried = await Effect.runPromise(
      retryHarness.orchestrator.restart("codex-work", retryImpact.confirmation),
    );
    expect(retried.type).toBe("completed");
    expect(retryHarness.events).toContain("stop:codex-work-2");
    expect(
      (await Effect.runPromise(retryHarness.orchestrator.profileEntries())).find(
        (entry) => entry.id === "codex-work",
      ),
    ).toMatchObject({ id: "codex-work", removed: true, status: null });

    // 2. Shutdown also stops the retained handle if the user quits before retrying.
    const shutdownHarness = createHarness(initial);
    await Effect.runPromise(shutdownHarness.orchestrator.initialize());
    await Promise.all([
      shutdownHarness.waitForReady("codex"),
      shutdownHarness.waitForReady("codex-work"),
    ]);

    shutdownHarness.stopFailures.set("codex-work", "permission denied");
    await Effect.runPromise(
      shutdownHarness.orchestrator.withSettingsChange(disablePlan.lifecycleProfileIds, (session) =>
        Effect.gen(function* () {
          const checked = yield* session.check(disablePlan, undefined);
          if (checked.type !== "accepted") throw new Error("Expected accepted disable change.");
          shutdownHarness.setProfiles(withDisabled);
          return yield* checked.apply;
        }),
      ),
    );
    await Effect.runPromise(
      shutdownHarness.orchestrator.withSettingsChange(
        removeDisabledPlan.lifecycleProfileIds,
        (session) =>
          Effect.gen(function* () {
            const checked = yield* session.check(removeDisabledPlan, undefined);
            if (checked.type !== "accepted") throw new Error("Expected accepted remove change.");
            shutdownHarness.setProfiles(withoutWork);
            return yield* checked.apply;
          }),
      ),
    );

    shutdownHarness.stopFailures.delete("codex-work");
    const stopped = await Effect.runPromise(shutdownHarness.orchestrator.stopAll());
    expect(stopped.map((runtime) => runtime.runtimeProfileId)).toContain("codex-work");
    expect(shutdownHarness.events).toContain("stop:codex-work-2");
  });
});
