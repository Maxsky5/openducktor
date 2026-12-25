import {
  type AgentSessionLiveSnapshot,
  type HostRuntimeStatus,
  knownRuntimeKindValues,
  type RuntimeInstanceSummary,
  type RuntimeLifecycleImpact,
  type RuntimeLifecycleKindImpact,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeRestartResult,
  type RuntimeSettingsApplication,
} from "@openducktor/contracts";
import type { Duration } from "effect";
import { Deferred, Effect } from "effect";
import {
  type RuntimeLifecycleBusyError,
  RuntimeSettingsError,
  type RuntimeShutdownError,
  type RuntimeUnavailableError,
} from "../errors";
import { errorMessage } from "../domain/failure-message";
import { formatRuntimeProfileLabel } from "../domain/runtime-profile-label";
import {
  createRuntimeImpactConfirmations,
  type ReviewedRuntimeImpact,
  reviewImpact,
} from "../domain/runtime-impact-review";
import {
  groupSessionsByWorkspace,
  hasLifecycleEffect,
  planRestart,
  type RuntimeProfilePlan,
  type RuntimeSettingsChange,
  settingsActionKey,
  stopsLiveWork,
} from "../domain/runtime-lifecycle-plan";
import type {
  RuntimeDrivers,
  RuntimeSessionProbe,
  RuntimeSessionTarget,
} from "../ports/runtime-driver";
import type {
  LiveSessionInventory,
  RuntimeObserver,
  RuntimeSettingsSource,
} from "../ports/runtime-orchestration-ports";
import { createRuntimeAdmissionGate, type RuntimeAdmissionGate } from "./runtime-admission-gate";
import { createRuntimeRegistry } from "./runtime-registry";
import type { RuntimeLifecycleReservation } from "./runtime-registry-types";

type RuntimeSettingsCheck =
  | {
      type: "accepted";
      /** Applies the checked change after the settings write, while the reservation is held. */
      apply: Effect.Effect<RuntimeSettingsApplication[]>;
    }
  | { type: "impact_changed"; impact: RuntimeLifecycleImpact };

/** A settings change that owns the lifecycle of its profiles until it ends. */
type RuntimeSettingsChangeSession<E> = {
  /**
   * Checks the latest change against the reserved profiles, the executables it starts, and the
   * reviewed impact. Call it after reading the latest settings and before writing them.
   */
  check(
    change: RuntimeSettingsChange,
    confirmation: string | undefined,
  ): Effect.Effect<RuntimeSettingsCheck, E | RuntimeSettingsError>;
};

export type RuntimeOrchestrator<E> = {
  /** Starts every enabled profile in the background. Never waits for a runtime to become ready. */
  initialize(): Effect.Effect<void>;
  status(profileId: RuntimeProfileId): Effect.Effect<HostRuntimeStatus | null>;
  /** Statuses of the default profiles (legacy projection). */
  statuses(): Effect.Effect<HostRuntimeStatus[]>;
  /** Entries of all active (non-removed) runtime profiles. */
  profileEntries(): Effect.Effect<RuntimeProfileEntry[]>;
  /** Waits until the start of the profile by `initialize` ends. It does not wait for a later start. */
  awaitFirstStart(profileId: RuntimeProfileId): Effect.Effect<void>;
  /** Returns the ready runtime of the profile, or why it is unavailable. It does not admit work. */
  requireReady(
    profileId: RuntimeProfileId,
  ): Effect.Effect<RuntimeInstanceSummary, RuntimeUnavailableError>;
  /** Runs `effect` as a control of the ready profile. A lifecycle action waits for it. */
  admit<A, E2, R>(
    profileId: RuntimeProfileId,
    effect: Effect.Effect<A, E2, R>,
  ): Effect.Effect<A, E2 | RuntimeUnavailableError, R>;
  /** Reads the live sessions a restart stops, with a confirmation bound to them. */
  restartImpact(
    profileId: RuntimeProfileId,
  ): Effect.Effect<RuntimeLifecycleImpact, E | RuntimeSettingsError>;
  restart(
    profileId: RuntimeProfileId,
    confirmation: string,
  ): Effect.Effect<RuntimeRestartResult, E | RuntimeLifecycleBusyError | RuntimeSettingsError>;
  /** Reads the impact of a settings change. Null when it starts, stops, or restarts nothing. */
  previewSettingsChange(
    change: RuntimeSettingsChange,
  ): Effect.Effect<RuntimeLifecycleImpact | null, E>;
  /**
   * Reserves `profileIds` for a settings change. No new work joins them until `use` ends. A change
   * that starts, stops, or restarts nothing reserves no profile.
   */
  withSettingsChange<A, E2>(
    profileIds: ReadonlyArray<RuntimeProfileId>,
    use: (session: RuntimeSettingsChangeSession<E>) => Effect.Effect<A, E2>,
  ): Effect.Effect<A, E2 | RuntimeLifecycleBusyError>;
  /** Stops every runtime. No runtime can start or become ready afterwards. */
  stopAll(): Effect.Effect<RuntimeInstanceSummary[], RuntimeShutdownError>;
  stopSession(target: RuntimeSessionTarget): Effect.Effect<void, E | RuntimeUnavailableError>;
  /**
   * Reports whether a native session is live. Only a ready runtime can answer. A runtime that is
   * not ready but still holds its process may run the session, so the probe fails with the reason.
   */
  probeSession(
    target: RuntimeSessionTarget,
  ): Effect.Effect<RuntimeSessionProbe, E | RuntimeUnavailableError>;
};

export type CreateRuntimeOrchestratorInput<E> = {
  drivers: RuntimeDrivers<E>;
  settings: RuntimeSettingsSource<E>;
  liveSessions: LiveSessionInventory<E>;
  observer: RuntimeObserver;
  /**
   * The gate of runtime-dependent controls. Pass one when other services must admit work before
   * the orchestrator exists.
   */
  admission?: RuntimeAdmissionGate;
  now?: () => Date;
  /** How long a lifecycle action or shutdown waits for admitted controls before it cancels them. */
  controlGrace?: Duration.Input;
};

const SETTINGS_CHANGED_MESSAGE =
  "Runtime settings changed while this save was in progress. Save again.";

/**
 * Runs at most one runtime of each enabled profile for every workspace. It starts enabled profiles,
 * restarts a profile after the user reviews the live work it stops, and applies saved settings changes.
 */
export const createRuntimeOrchestrator = <E>({
  drivers,
  settings,
  liveSessions,
  observer,
  admission = createRuntimeAdmissionGate(),
  now = () => new Date(),
  controlGrace = "10 seconds",
}: CreateRuntimeOrchestratorInput<E>): RuntimeOrchestrator<E> => {
  const registry = createRuntimeRegistry({
    admission,
    drivers,
    onStatusChanged: (change) => observer.statusChanged(change),
    now,
    controlGrace,
  });
  const confirmations = createRuntimeImpactConfirmations();
  /** The end of the start of each profile that `initialize` started. */
  const firstStarts = new Map<RuntimeProfileId, Deferred.Deferred<void>>();

  /** Holds lifecycle ownership while the action runs, so no new work can join it. */
  const withReservation = <A, E2>(
    profileIds: ReadonlyArray<RuntimeProfileId>,
    use: (reservation: RuntimeLifecycleReservation) => Effect.Effect<A, E2>,
  ) =>
    Effect.acquireUseRelease(registry.reserve(profileIds), use, (reservation) =>
      reservation.release(),
    );

  /** Reads the current impact and issues a confirmation bound to it. */
  const readImpact = (actionKey: string, plans: ReadonlyArray<RuntimeProfilePlan>) =>
    Effect.gen(function* () {
      const runtimeIds = new Map<string, string | null>();
      const kinds: RuntimeLifecycleKindImpact[] = [];
      const snapshots: AgentSessionLiveSnapshot[] = [];
      for (const plan of plans.filter(hasLifecycleEffect)) {
        const { id: profileId, runtimeKind: kind, executablePath } = plan.profile;
        const status = plan.created ? null : yield* registry.status(profileId);
        const runtimeId = status?.runtimeId ?? null;
        if (!plan.created) {
          runtimeIds.set(profileId, runtimeId);
        }
        kinds.push({
          kind,
          runtimeProfileId: profileId,
          runtimeId,
          effect: plan.effect,
          oldExecutablePath: plan.oldExecutablePath,
          newExecutablePath: plan.effect === "stop" ? null : executablePath,
        });
        if (stopsLiveWork(plan.effect)) {
          snapshots.push(...(yield* liveSessions.listAffectedSessions(profileId)));
        }
      }
      const workspaces = yield* settings.listWorkspaces();
      const review: ReviewedRuntimeImpact = reviewImpact(actionKey, runtimeIds, snapshots);
      const impact: RuntimeLifecycleImpact = {
        kinds,
        workspaces: groupSessionsByWorkspace(workspaces, snapshots),
        confirmation: confirmations.issue(review),
      };
      return { impact, review };
    });

  const configurePlans = (plans: ReadonlyArray<RuntimeProfilePlan>) =>
    Effect.forEach(plans, (plan) => registry.configure(plan.profile, { removed: plan.removed }), {
      discard: true,
    });

  const startProfile = (profile: RuntimeProfileSettings) =>
    withReservation([profile.id], (reservation) =>
      reservation.apply(profile.id, {
        trigger: "host_startup",
        profile,
      }),
    ).pipe(
      Effect.catch((cause) =>
        Effect.sync(() =>
          observer.backgroundFailure(
            `Cannot start the ${formatRuntimeProfileLabel(drivers[profile.runtimeKind].descriptor.label, profile.name)} runtime at host startup: ${cause.message}`,
          ),
        ),
      ),
    );

  const applySettingsChange = (
    reservation: RuntimeLifecycleReservation,
    change: RuntimeSettingsChange,
  ) =>
    Effect.gen(function* () {
      yield* configurePlans(change.plans.filter((plan) => !hasLifecycleEffect(plan)));
      return yield* Effect.forEach(
        change.plans.filter(hasLifecycleEffect),
        (plan) =>
          reservation
            .apply(plan.profile.id, {
              trigger: "settings",
              profile: plan.profile,
              removed: plan.removed,
            })
            .pipe(
              Effect.map((outcome): RuntimeSettingsApplication => ({
                kind: plan.profile.runtimeKind,
                runtimeProfileId: plan.profile.id,
                effect: plan.effect,
                outcome: outcome.type === "completed" ? "applied" : "failed",
                message:
                  outcome.type === "completed" ? null : (outcome.status.failure?.message ?? null),
              })),
            ),
        { concurrency: "unbounded" },
      );
    });

  const settingsChangeSession = (
    reservation: RuntimeLifecycleReservation,
  ): RuntimeSettingsChangeSession<E> => ({
    check: (change, confirmation) =>
      Effect.gen(function* () {
        const reserved = reservation.profileIds;
        if (
          change.lifecycleProfileIds.length !== reserved.length ||
          change.lifecycleProfileIds.some((profileId) => !reserved.includes(profileId))
        ) {
          return yield* new RuntimeSettingsError({
            field: "runtimeProfiles",
            message: SETTINGS_CHANGED_MESSAGE,
          });
        }
        const accepted = {
          type: "accepted" as const,
          apply: applySettingsChange(reservation, change),
        };
        if (change.lifecycleProfileIds.length === 0) return accepted;
        yield* Effect.forEach(
          change.plans.filter((plan) => plan.effect === "start" || plan.effect === "replace"),
          (plan) =>
            drivers[plan.profile.runtimeKind].validateExecutable(plan.profile).pipe(
              Effect.mapError(
                (cause) =>
                  new RuntimeSettingsError({
                    field: `runtimeProfiles.${plan.profile.id}.executablePath`,
                    message: `Cannot use ${plan.profile.executablePath} for runtime profile "${plan.profile.name}" (${drivers[plan.profile.runtimeKind].descriptor.label}): ${errorMessage(cause)} Fix the executable path, then save again.`,
                    cause,
                  }),
              ),
            ),
          { discard: true },
        );
        const current = yield* readImpact(settingsActionKey(change), change.plans);
        const hasSessions = current.impact.workspaces.length > 0;
        if (hasSessions && !confirmations.accept(confirmation, current.review)) {
          return { type: "impact_changed" as const, impact: current.impact };
        }
        return accepted;
      }),
  });

  const resolveRestartTarget = (profileId: RuntimeProfileId) =>
    Effect.gen(function* () {
      const profiles = yield* settings.readRuntimeProfiles();
      const found = profiles.find((profile) => profile.id === profileId);
      if (found) return { profile: found, removed: false as const };
      const pendingRemoval = yield* registry.pendingRemovalProfile(profileId);
      if (pendingRemoval) return { profile: pendingRemoval, removed: true as const };
      return yield* new RuntimeSettingsError({
        field: "runtimeProfileId",
        message: `Runtime profile "${profileId}" was not found or has been removed.`,
      });
    });

  return {
    initialize: () =>
      Effect.gen(function* () {
        const saved = yield* Effect.result(settings.readRuntimeProfiles());
        if (saved._tag === "Failure") {
          const message = errorMessage(saved.failure);
          yield* Effect.forEach(knownRuntimeKindValues, (kind) =>
            registry.recordConfigurationFailure(kind, message),
          );
          return;
        }
        for (const profile of saved.success) {
          if (!profile.enabled) {
            yield* registry.configure(profile);
            continue;
          }
          const ended = Deferred.makeUnsafe<void>();
          firstStarts.set(profile.id, ended);
          yield* Effect.forkDetach(
            startProfile(profile).pipe(Effect.ensuring(Deferred.succeed(ended, undefined))),
          );
        }
      }),
    status: (profileId) => registry.status(profileId),
    statuses: () => registry.statuses(),
    profileEntries: () => registry.profileEntries(),
    awaitFirstStart: (profileId) =>
      Effect.suspend(() => {
        const ended = firstStarts.get(profileId);
        return ended ? Deferred.await(ended) : Effect.void;
      }),
    requireReady: (profileId) => registry.requireReady(profileId),
    admit: (profileId, effect) => admission.admit(profileId, effect),
    restartImpact: (profileId) =>
      Effect.gen(function* () {
        const target = yield* resolveRestartTarget(profileId);
        const { impact } = yield* readImpact(`restart:${profileId}`, [
          planRestart(target.profile, { removed: target.removed }),
        ]);
        return impact;
      }),
    restart: (profileId, confirmation) =>
      withReservation([profileId], (reservation) =>
        Effect.gen(function* () {
          // Read the saved choice under the reservation, so a concurrent save cannot interleave.
          const target = yield* resolveRestartTarget(profileId);
          const plan = planRestart(target.profile, { removed: target.removed });
          const current = yield* readImpact(`restart:${profileId}`, [plan]);
          if (!confirmations.accept(confirmation, current.review)) {
            return { type: "impact_changed" as const, impact: current.impact };
          }
          const outcome = yield* reservation.apply(profileId, {
            trigger: "restart",
            profile: plan.profile,
            removed: target.removed,
          });
          return { type: outcome.type, status: outcome.status };
        }),
      ),
    previewSettingsChange: (change) =>
      change.lifecycleProfileIds.length === 0
        ? Effect.succeed(null)
        : readImpact(settingsActionKey(change), change.plans).pipe(
            Effect.map(({ impact }) => impact),
          ),
    withSettingsChange: (profileIds, use) =>
      withReservation(profileIds, (reservation) => use(settingsChangeSession(reservation))),
    stopAll: () => registry.stopAll(),
    stopSession: (target) => registry.stopSession(target),
    probeSession: (target) => registry.probeSession(target),
  };
};
