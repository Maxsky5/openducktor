import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import {
  type HostRuntimeSnapshot,
  type RuntimeInstanceSummary,
  type RuntimeKind,
  type RuntimeLifecycleImpact,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeRestartResult,
  type RuntimeSettingsApplication,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveInput,
  type SettingsSnapshotSaveResult,
} from "@openducktor/contracts";
import { type RuntimeProfileChange } from "@openducktor/contracts/runner-link";
import { planSettingsChange, type RuntimeOrchestrator } from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type {
  PreparedSettingsSnapshot,
  WorkspaceSettingsService,
  SettingsWriteResult,
} from "../workspaces/workspace-settings-model";
import {
  mapRuntimeBusy,
  mapRuntimeSettings,
  mapRuntimeUnavailable,
} from "./runtime-orchestration-errors";
import type { RuntimeProfileSessionsPort } from "../../ports/runtime-profile-store-port";
import type { RuntimeProfileService } from "./runtime-profile-service";
import { previewSavedSessionImpacts } from "./runtime-profile-settings";

/** The shared runtimes of a runner: their start, their status, and their restart. */
export type RunnerRuntimeService = {
  /** Starts every enabled profile in the background. Never waits for a runtime to become ready. */
  initialize(): Effect.Effect<void>;
  /** Waits until each start of `initialize` ended. */
  awaitStartup(): Effect.Effect<void>;
  /** The runtime part of the host snapshot. The command handler adds the MCP bridge status. */
  snapshot(): Effect.Effect<Omit<HostRuntimeSnapshot, "mcpBridge">, HostError>;
  requireRuntime(
    kind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ): Effect.Effect<RuntimeInstanceSummary, HostError>;
  restartImpact(
    kind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ): Effect.Effect<RuntimeLifecycleImpact, HostError>;
  restart(
    kind: RuntimeKind,
    confirmation: string,
    runtimeProfileId?: RuntimeProfileId,
  ): Effect.Effect<RuntimeRestartResult, HostError>;
};

/** The runtime part of a settings save, which the server joins to the settings write. */
export type HostRuntimeSettingsService = {
  previewSettings(
    snapshot: SettingsSnapshotSaveInput,
  ): Effect.Effect<SettingsSnapshotRuntimePreview, HostError>;
  saveSettings(input: {
    snapshot: SettingsSnapshotSaveInput;
    runtimeConfirmation?: string | undefined;
  }): Effect.Effect<SettingsSnapshotSaveResult, HostError>;
  /** The sequence number of the latest save that changed the runtime profiles. */
  latestProfileCommitSeq(runnerId: string): number;
};

export type HostRuntimeService = RunnerRuntimeService & HostRuntimeSettingsService;

/** The result of the check of a reserved settings change. */
export type RuntimeSettingsCheckResult =
  | {
      type: "accepted";
      /** Applies the checked change after the settings write, while the reservation is held. */
      apply: Effect.Effect<RuntimeSettingsApplication[], HostError>;
    }
  | { type: "impact_changed"; impact: RuntimeLifecycleImpact };

/** The runtime lifecycle of a profile change, with the reservation of its profiles. */
export type RuntimeSettingsChangePort = {
  /** The live work that the change stops. Null when it starts, stops, or restarts nothing. */
  preview(change: RuntimeProfileChange): Effect.Effect<RuntimeLifecycleImpact | null, HostError>;
  /** Reserves the profiles of the change until `use` ends. No new work joins them meanwhile. */
  withChange<A, E>(
    change: RuntimeProfileChange,
    use: (session: {
      check(confirmation: string | undefined): Effect.Effect<RuntimeSettingsCheckResult, HostError>;
    }) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | HostError>;
};

/** The settings changes of the orchestrator of the shared runtimes, with host errors. */
export const createRuntimeSettingsChanges = (
  orchestrator: Pick<
    RuntimeOrchestrator<HostError>,
    "previewSettingsChange" | "withSettingsChange"
  >,
): RuntimeSettingsChangePort => {
  const plan = (change: RuntimeProfileChange) =>
    planSettingsChange(
      change.currentProfiles,
      change.nextProfiles,
      new Set(change.secretChangedProfileIds),
    );
  return {
    preview: (change) => orchestrator.previewSettingsChange(plan(change)),
    withChange: (change, use) => {
      const planned = plan(change);
      return mapRuntimeBusy(
        orchestrator.withSettingsChange(planned.lifecycleProfileIds, (session) =>
          use({
            check: (confirmation) => mapRuntimeSettings(session.check(planned, confirmation)),
          }),
        ),
      );
    },
  };
};

const nonEmptyErrorMessage = (error: { message: string }, fallback: string): string => {
  const trimmed = error.message.trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

const profileChangeOf = (
  profilePlan: NonNullable<PreparedSettingsSnapshot["profilePlan"]>,
): RuntimeProfileChange => ({
  currentProfiles: [...profilePlan.currentProfiles],
  nextProfiles: [...profilePlan.nextProfiles],
  secretChangedProfileIds: [...profilePlan.secretChangedProfileIds],
});

/**
 * The shared runtimes of a runner. The orchestrator owns the runtime lifecycle; this service adds
 * the host instance identity and the removed profiles.
 */
export const createRunnerRuntimeService = ({
  hostInstanceId,
  orchestrator,
  runtimeProfileService,
}: {
  hostInstanceId: string;
  orchestrator: RuntimeOrchestrator<HostError>;
  runtimeProfileService: Pick<
    RuntimeProfileService,
    "requireProfileForKind" | "listRemovedSummaries"
  >;
}): RunnerRuntimeService => ({
  initialize: () => orchestrator.initialize(),
  awaitStartup: () => orchestrator.awaitStartup(),
  snapshot: () =>
    Effect.gen(function* () {
      const runtimes = yield* orchestrator.statuses();
      const orchestratorEntries = yield* orchestrator.profileEntries();
      const entryIds = new Set(orchestratorEntries.map((entry) => entry.id));
      const removedSummaries = yield* runtimeProfileService.listRemovedSummaries();
      const removedEntries: RuntimeProfileEntry[] = removedSummaries
        .filter((profile) => !entryIds.has(profile.id))
        .map((profile) => ({
          id: profile.id,
          runtimeKind: profile.runtimeKind,
          name: profile.name,
          removed: true,
          revision: 0,
          status: null,
        }));
      return {
        hostInstanceId,
        runtimes,
        runtimeProfiles: [...orchestratorEntries, ...removedEntries],
      };
    }),
  requireRuntime: (kind, runtimeProfileId) =>
    runtimeProfileService
      .requireProfileForKind(kind, runtimeProfileId, {
        rejectRemoved: true,
        operation: "runtime.requireReady",
      })
      .pipe(
        Effect.flatMap(({ profileId }) =>
          mapRuntimeUnavailable(orchestrator.requireReady(profileId)),
        ),
      ),
  restartImpact: (kind, runtimeProfileId) =>
    runtimeProfileService
      .requireProfileForKind(kind, runtimeProfileId)
      .pipe(
        Effect.flatMap(({ profileId }) =>
          mapRuntimeSettings(orchestrator.restartImpact(profileId)),
        ),
      ),
  restart: (kind, confirmation, runtimeProfileId) =>
    runtimeProfileService
      .requireProfileForKind(kind, runtimeProfileId)
      .pipe(
        Effect.flatMap(({ profileId }) =>
          mapRuntimeSettings(mapRuntimeBusy(orchestrator.restart(profileId, confirmation))),
        ),
      ),
});

/**
 * The runtime part of a settings save. The runtime changes of the runner join the settings write
 * of the server: the reservation, the check inside the config write lock, and the apply after it.
 */
export const createHostRuntimeSettingsService = ({
  runnerId: owner,
  settingsChanges,
  settingsService,
  profileSessions,
  onProfilesCommitted,
}: {
  runnerId: RunnerIdSource;
  settingsChanges: RuntimeSettingsChangePort;
  settingsService: Pick<
    WorkspaceSettingsService,
    "prepareSettingsSnapshot" | "saveSettingsSnapshotWith"
  >;
  /** The saved sessions of the server that a profile change affects. */
  profileSessions: Pick<RuntimeProfileSessionsPort, "countSavedSessions">;
  /**
   * Gets the profiles of a save that changed them, with the sequence number of that save. A later
   * save can commit before it ends, so it compares its number with `latestProfileCommitSeq`.
   */
  onProfilesCommitted?:
    | ((
        profiles: readonly RuntimeProfileSettings[],
        commitSeq: number,
      ) => Effect.Effect<void, HostError>)
    | undefined;
}): HostRuntimeSettingsService => {
  const commits = new Map<string, number>();
  const latestProfileCommitSeq = (runnerId: string) => commits.get(runnerId) ?? 0;
  return {
    latestProfileCommitSeq,
    previewSettings: (snapshot) =>
      Effect.gen(function* () {
        const prepared = yield* settingsService.prepareSettingsSnapshot(snapshot);
        if (!prepared.profilePlan) return { impact: null };
        const impact = yield* settingsChanges.preview(profileChangeOf(prepared.profilePlan));
        const profileSessionImpacts = yield* previewSavedSessionImpacts(
          profileSessions,
          prepared.profilePlan,
        );
        const result: SettingsSnapshotRuntimePreview = { impact };
        if (profileSessionImpacts.length > 0) {
          result.profileSessionImpacts = profileSessionImpacts;
        }
        return result;
      }),
    // A drain of admitted controls can take a long time, so take the lifecycle reservation before
    // the config write lock. The lock then covers the runtime check and the write. The runtime
    // changes apply after the lock, while the reservation still blocks new work. Usage path
    // resolution runs after the reservation releases so slow mounts cannot block a ready runtime.
    saveSettings: ({ snapshot, runtimeConfirmation }) =>
      Effect.gen(function* () {
        const draft = yield* settingsService.prepareSettingsSnapshot(snapshot);
        if (!draft.profilePlan) {
          const saved = yield* settingsService.saveSettingsSnapshotWith(draft, (write) => write);
          return settingsResult(saved, []);
        }
        const runnerId = yield* readRunnerId(owner);
        const change = profileChangeOf(draft.profilePlan);
        const hasProfileChanges =
          planSettingsChange(
            change.currentProfiles,
            change.nextProfiles,
            new Set(change.secretChangedProfileIds),
          ).plans.length > 0;
        const applied = yield* settingsChanges.withChange(change, (session) =>
          Effect.gen(function* () {
            const committed = yield* settingsService.saveSettingsSnapshotWith(draft, (write) =>
              Effect.gen(function* () {
                // Recheck the runtime impact inside the config write lock. The write fails when
                // the runtime settings changed after `draft` read them.
                const check = yield* session.check(runtimeConfirmation);
                if (check.type === "impact_changed") {
                  return { type: "runtime_impact_changed" as const, impact: check.impact };
                }
                const persistence = yield* write;
                const commitSeq = latestProfileCommitSeq(runnerId) + (hasProfileChanges ? 1 : 0);
                if (hasProfileChanges) commits.set(runnerId, commitSeq);
                return {
                  type: "saved" as const,
                  ...persistence,
                  apply: check.apply,
                  commitSeq,
                };
              }),
            );
            if (committed.type === "runtime_impact_changed") return committed;
            const runtimeApplications = yield* committed.apply;
            return {
              type: "applied" as const,
              shared: committed.shared,
              preferences: committed.preferences,
              workspaces: committed.workspaces,
              runtimeApplications,
              commitSeq: committed.commitSeq,
            };
          }),
        );
        if (applied.type === "runtime_impact_changed") return applied;
        let usageRefreshError: string | undefined;
        // The runner commit checked that its profiles were the reviewed profiles and wrote the
        // reviewed plan, so the profiles of the save are the next profiles of the plan.
        if (onProfilesCommitted && hasProfileChanges) {
          const refreshed = yield* Effect.result(
            onProfilesCommitted(change.nextProfiles, applied.commitSeq),
          );
          if (refreshed._tag === "Failure") {
            usageRefreshError = nonEmptyErrorMessage(
              refreshed.failure,
              "Failed to refresh Usage sources after saving settings.",
            );
          }
        }
        return {
          ...settingsResult(applied, applied.runtimeApplications),
          ...(usageRefreshError && { usageRefreshError }),
        };
      }),
  };
};

const settingsResult = (
  { preferences, shared, workspaces }: SettingsWriteResult,
  runtimeApplications: RuntimeSettingsApplication[],
): Exclude<SettingsSnapshotSaveResult, { type: "runtime_impact_changed" }> =>
  preferences !== "saved" && preferences !== "unchanged"
    ? { type: "partial", shared: "saved", preferences, workspaces, runtimeApplications }
    : { type: "saved", shared, preferences, workspaces, runtimeApplications };
