import {
  type HostRuntimeSnapshot,
  type RuntimeInstanceSummary,
  type RuntimeKind,
  type RuntimeLifecycleImpact,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeRestartResult,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveInput,
  type SettingsSnapshotSaveResult,
} from "@openducktor/contracts";
import { planSettingsChange, type RuntimeOrchestrator } from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type {
  PreparedSettingsSnapshot,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-model";
import {
  mapRuntimeBusy,
  mapRuntimeSettings,
  mapRuntimeUnavailable,
} from "./runtime-orchestration-errors";
import type { RuntimeProfileService } from "./runtime-profile-service";

export type HostRuntimeService = {
  /** Starts every enabled profile in the background. Never waits for a runtime to become ready. */
  initialize(): Effect.Effect<void>;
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
  previewSettings(
    snapshot: SettingsSnapshotSaveInput,
  ): Effect.Effect<SettingsSnapshotRuntimePreview, HostError>;
  saveSettings(input: {
    snapshot: SettingsSnapshotSaveInput;
    runtimeConfirmation?: string | undefined;
  }): Effect.Effect<SettingsSnapshotSaveResult, HostError>;
};

const nonEmptyErrorMessage = (error: { message: string }, fallback: string): string => {
  const trimmed = error.message.trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

const planChangeForPrepared = (prepared: PreparedSettingsSnapshot) =>
  planSettingsChange(
    prepared.profilePlan.currentProfiles,
    prepared.profilePlan.nextProfiles,
    prepared.profilePlan.secretChangedProfileIds,
  );

/**
 * The host use cases of the shared runtimes. The orchestrator owns the runtime lifecycle; this
 * service adds the host instance identity and joins runtime changes to the settings save.
 */
export const createHostRuntimeService = ({
  hostInstanceId,
  orchestrator,
  settingsService,
  runtimeProfileService,
  onProfilesCommitted,
}: {
  hostInstanceId: string;
  orchestrator: RuntimeOrchestrator<HostError>;
  settingsService: Pick<
    WorkspaceSettingsService,
    "prepareSettingsSnapshot" | "saveSettingsSnapshotWith"
  >;
  runtimeProfileService: Pick<
    RuntimeProfileService,
    | "requireProfileForKind"
    | "listActiveProfiles"
    | "listRemovedSummaries"
    | "previewSavedSessionImpacts"
  >;
  onProfilesCommitted?:
    | ((
        profiles: readonly RuntimeProfileSettings[],
        isLatestCommit: () => boolean,
      ) => Effect.Effect<void, HostError>)
    | undefined;
}): HostRuntimeService => {
  let latestProfileCommitSeq = 0;
  return {
    initialize: () => orchestrator.initialize(),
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
    previewSettings: (snapshot) =>
      Effect.gen(function* () {
        const prepared = yield* settingsService.prepareSettingsSnapshot(snapshot);
        const change = planChangeForPrepared(prepared);
        const impact = yield* orchestrator.previewSettingsChange(change);
        const profileSessionImpacts = yield* runtimeProfileService.previewSavedSessionImpacts(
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
        const change = planChangeForPrepared(draft);
        const hasProfileChanges = change.plans.length > 0;
        const applied = yield* mapRuntimeBusy(
          orchestrator.withSettingsChange(change.lifecycleProfileIds, (session) =>
            Effect.gen(function* () {
              const committed = yield* settingsService.saveSettingsSnapshotWith(draft, (write) =>
                Effect.gen(function* () {
                  // Recheck the runtime impact inside the config write lock. The write fails when
                  // the runtime settings changed after `draft` read them.
                  const check = yield* mapRuntimeSettings(
                    session.check(change, runtimeConfirmation),
                  );
                  if (check.type === "impact_changed") {
                    return { type: "runtime_impact_changed" as const, impact: check.impact };
                  }
                  const persistence = yield* write;
                  const commitSeq = hasProfileChanges
                    ? ++latestProfileCommitSeq
                    : latestProfileCommitSeq;
                  const committedProfiles =
                    onProfilesCommitted && hasProfileChanges
                      ? yield* Effect.result(runtimeProfileService.listActiveProfiles())
                      : null;
                  return {
                    type: "saved" as const,
                    ...persistence,
                    apply: check.apply,
                    commitSeq,
                    committedProfiles,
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
                committedProfiles: committed.committedProfiles,
              };
            }),
          ),
        );
        if (applied.type === "runtime_impact_changed") return applied;
        let usageRefreshError: string | undefined;
        if (onProfilesCommitted && applied.committedProfiles !== null) {
          if (applied.committedProfiles._tag === "Success") {
            const refreshed = yield* Effect.result(
              onProfilesCommitted(
                applied.committedProfiles.success,
                () => applied.commitSeq === latestProfileCommitSeq,
              ),
            );
            if (refreshed._tag === "Failure") {
              usageRefreshError = nonEmptyErrorMessage(
                refreshed.failure,
                "Failed to refresh Usage sources after saving settings.",
              );
            }
          } else {
            usageRefreshError = nonEmptyErrorMessage(
              applied.committedProfiles.failure,
              "Failed to read committed runtime profiles for Usage refresh.",
            );
          }
        }
        const result: SettingsSnapshotSaveResult =
          applied.preferences !== "saved" && applied.preferences !== "unchanged"
            ? {
                type: "partial",
                shared: "saved",
                preferences: applied.preferences,
                workspaces: applied.workspaces,
                runtimeApplications: applied.runtimeApplications,
              }
            : {
                type: "saved",
                shared: applied.shared,
                preferences: applied.preferences,
                workspaces: applied.workspaces,
                runtimeApplications: applied.runtimeApplications,
              };
        if (usageRefreshError) result.usageRefreshError = usageRefreshError;
        return result;
      }),
  };
};
