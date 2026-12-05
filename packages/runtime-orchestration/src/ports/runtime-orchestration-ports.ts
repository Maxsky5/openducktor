import type {
  AgentSessionLiveSnapshot,
  HostRuntimeLifecycleState,
  HostRuntimeStatus,
  RuntimeKind,
  RuntimeProfileId,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import type { Effect } from "effect";

/** A configured workspace. Lifecycle reviews group affected sessions by workspace. */
export type RuntimeWorkspace = {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly repoPath: string;
};

/** Reads the saved runtime profiles and the configured workspaces. */
export type RuntimeSettingsSource<E> = {
  readRuntimeProfiles(): Effect.Effect<ReadonlyArray<RuntimeProfileSettings>, E>;
  listWorkspaces(): Effect.Effect<ReadonlyArray<RuntimeWorkspace>, E>;
};

/** Lists the live sessions that a lifecycle action of a profile stops or detaches. */
export type LiveSessionInventory<E> = {
  listAffectedSessions(
    runtimeProfileId: RuntimeProfileId,
  ): Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, E>;
};

export type RuntimeStatusChange = {
  readonly runtimeProfileId: RuntimeProfileId;
  readonly runtimeKind: RuntimeKind;
  readonly profileName: string;
  readonly removed: boolean;
  readonly revision: number;
  readonly status: HostRuntimeStatus | null;
  /** Undefined for the first status of the profile. */
  readonly previousState: HostRuntimeLifecycleState | undefined;
};

/** Receives every status change and every failure that no caller can receive. */
export type RuntimeObserver = {
  statusChanged(change: RuntimeStatusChange): void;
  backgroundFailure(message: string): void;
};
