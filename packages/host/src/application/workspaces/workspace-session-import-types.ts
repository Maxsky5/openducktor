import type { RuntimeProfileId, WorkspaceSessionExternal } from "@openducktor/contracts";
import type { Deferred, Fiber } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { SerialLane } from "../../effect/serial-gate";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { RuntimeSessionImportPort } from "../../ports/runtime-session-import-port";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import type { WorkspaceSessionServiceDependencies } from "./workspace-session-service";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

export const MAX_CATALOGS = 8;
export const MAX_RECORDS = 100_000;
export const MAX_BYTES = 64 * 1024 * 1024;
export const LIFETIME = 10 * 60_000;

export type WorkspaceSessionImportCatalog = {
  workspaceId: string;
  runtimeKind: string;
  runtimeProfileId: RuntimeProfileId;
  repoPath: string;
  runtimeId: string;
  controller: AbortController;
  result: Deferred.Deferred<WorkspaceSessionExternal[], HostError>;
  fiber?: Fiber.Fiber<void, never>;
  expiry?: Fiber.Fiber<void, never>;
  cursors: Map<string, { search: string; offset: number; pageSize: number }>;
  gate: SerialLane;
  readers: Set<Fiber.Fiber<WorkspaceSessionExternal[], HostError>>;
  failure?: HostError;
  discovery?: {
    owned: Set<string>;
    allowed: Set<string>;
    eligibleDirectories: Map<string, boolean>;
    records: Map<string, WorkspaceSessionExternal>;
    reader: ReturnType<RuntimeSessionImportPort["scanSessions"]>;
    done: boolean;
    bytes: number;
    scanned: number;
  };
};

export type WorkspaceSessionImportDependencies = Pick<
  WorkspaceSessionServiceDependencies,
  "store" | "runtime" | "git"
> & {
  settings: Pick<WorkspaceSettingsService, "readRepoSettings" | "getWorkspaceCatalog">;
  registry: AgentSessionLiveAdapterRegistryPort;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  lifecycle: TaskSessionLifecycleCoordinator;
  /** Admits the attachment like any session control, so a lifecycle action waits for it. */
  runtimeAdmission: RuntimeAdmissionPort;
};
