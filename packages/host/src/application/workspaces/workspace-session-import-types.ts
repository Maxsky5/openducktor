import { type RunnerConnection, type RunnerIdSource } from "../../ports/runner-registry-port";
import type { RuntimeProfileId, WorkspaceSessionExternal } from "@openducktor/contracts";
import type { Deferred, Effect, Fiber } from "effect";
import type { JSONType } from "zod";
import type { HostError } from "../../effect/host-errors";
import type { SerialLane } from "../../effect/serial-gate";
import type {
  AgentSessionLiveAdapterBinding,
  AgentSessionLiveAdapterScope,
} from "../../ports/agent-session-live-adapter-port";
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
  runnerId: string;
  connection: RunnerConnection | null;
  workspaceId: string;
  runtimeKind: string;
  runtimeProfileId: RuntimeProfileId;
  /** The canonical checkout folder of the workspace, for the worktree reads of discovery. */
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
    reader: WorkspaceSessionImportScan;
    done: boolean;
    bytes: number;
    scanned: number;
  };
};

/**
 * The scan of the root conversations of one workspace checkout. The rows are the raw metadata of
 * the runtime, which discovery checks.
 */
type WorkspaceSessionImportScan = {
  next(): Effect.Effect<IteratorResult<readonly JSONType[]>, HostError>;
  /** Ends a scan that the runner keeps. A scan of this process ends with its abort signal. */
  close?(): Effect.Effect<void>;
};

/** The runtime adapter of one started runtime, for the discovery and the import of sessions. */
export type WorkspaceSessionImportAdapter = {
  readonly binding: AgentSessionLiveAdapterBinding;
  readonly sessionImport: Pick<RuntimeSessionImportPort, "inspectSession"> & {
    scanSessions(
      input: Parameters<RuntimeSessionImportPort["scanSessions"]>[0],
    ): WorkspaceSessionImportScan;
  };
};

/** The runtime adapters of the runner. A restarted runtime has a new adapter with a new ID. */
export type WorkspaceSessionImportAdapters = {
  resolveForScope(
    scope: AgentSessionLiveAdapterScope,
  ): Effect.Effect<WorkspaceSessionImportAdapter, HostError>;
};

export type WorkspaceSessionImportDependencies = Pick<
  WorkspaceSessionServiceDependencies,
  "store" | "runtime" | "git" | "checkoutReads"
> & {
  /** The selected runner runs the imported sessions. */
  runnerId: RunnerIdSource;
  settings: Pick<WorkspaceSettingsService, "readRepoSettings" | "getWorkspaceCatalog">;
  registry: WorkspaceSessionImportAdapters;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  lifecycle: TaskSessionLifecycleCoordinator;
  /** Admits the attachment like any session control, so a lifecycle action waits for it. */
  runtimeAdmission: RuntimeAdmissionPort;
};
