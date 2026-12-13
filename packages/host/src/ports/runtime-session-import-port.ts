import type { AgentSessionModelSelection, WorkspaceSessionExternal } from "@openducktor/contracts";
import type { RuntimeSessionImportRequest } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
type HostSessionImportSource = {
  metadata: WorkspaceSessionExternal;
  selectedModel: AgentSessionModelSelection | null;
  attach: Effect.Effect<void, HostError>;
  dispose?: Effect.Effect<void>;
};
export type RuntimeSessionImportPort = {
  /** Scans root conversations for one workspace checkout of the shared runtime. */
  scanSessions(input: { runnerId: string; workspaceId: string; signal: AbortSignal }): {
    next(): Effect.Effect<IteratorResult<WorkspaceSessionExternal[]>, HostError>;
  };
  inspectSession(
    input: RuntimeSessionImportRequest,
  ): Effect.Effect<HostSessionImportSource, HostError>;
};
