import type {
  LiveSessionInventory,
  RuntimeAdmissionGate,
  RuntimeOrchestrator,
  RuntimeSettingsSource,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import { type HostError } from "../../effect/host-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import type { RunnerRuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";
import { mapRuntimeShutdown, mapRuntimeUnavailable } from "./runtime-orchestration-errors";
import type { RuntimeProfileService } from "./runtime-profile-service";

/** Admits host controls through the runtime admission gate, with host errors. */
export const createRuntimeAdmissionPort = (
  gate: RuntimeAdmissionGate,
): RunnerRuntimeAdmissionPort => ({
  admit: (runtimeProfileId, effect) => mapRuntimeUnavailable(gate.admit(runtimeProfileId, effect)),
  admitWithCancel: (runtimeProfileId, control) =>
    mapRuntimeUnavailable(
      gate.admitWithCancel(runtimeProfileId, (cancelled) =>
        control(mapRuntimeUnavailable(cancelled)),
      ),
    ),
});

/** Gives host services the shared runtimes of the orchestrator, with host errors. */
export const createRuntimeRegistryPort = (
  orchestrator: RuntimeOrchestrator<HostError>,
): RuntimeRegistryPort => ({
  status: (profileId) => orchestrator.status(profileId),
  statuses: () => orchestrator.statuses(),
  profileEntries: () => orchestrator.profileEntries(),
  requireReady: (profileId, options) =>
    mapRuntimeUnavailable(
      options?.waitForFirstStart
        ? Effect.andThen(
            orchestrator.awaitFirstStart(profileId),
            orchestrator.requireReady(profileId),
          )
        : orchestrator.requireReady(profileId),
    ),
  stopAllRuntimes: () => mapRuntimeShutdown(orchestrator.stopAll()),
  stopSession: (input) => mapRuntimeUnavailable(orchestrator.stopSession(input)),
  probeSessionStatus: (input) => mapRuntimeUnavailable(orchestrator.probeSession(input)),
});

/** Reads the saved runtime profiles and workspace catalog. */
export const createRuntimeSettingsSource = (
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">,
  runtimeProfileService: Pick<RuntimeProfileService, "listActiveProfiles">,
): RuntimeSettingsSource<HostError> => ({
  readRuntimeProfiles: () => runtimeProfileService.listActiveProfiles(),
  listWorkspaces: () =>
    settingsConfig
      .readWorkspaceCatalogSnapshot()
      .pipe(Effect.map((snapshot) => snapshot.workspaces)),
});

/** Lists the live sessions that a lifecycle action of a runtime profile stops or detaches. */
export const createLiveSessionInventory = (
  liveSessions: Pick<AgentSessionLiveStateService, "listRuntimeSessions">,
): LiveSessionInventory<HostError> => ({
  listAffectedSessions: (runtimeProfileId) => liveSessions.listRuntimeSessions(runtimeProfileId),
});
