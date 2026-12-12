import type {
  AgentSessionModelSelection,
  AgentSessionRepositoryScope,
  WorkspaceSessionExternal,
} from "@openducktor/contracts";
import type { SessionRef } from "../types/agent-orchestrator";

export type RuntimeSessionImportSource = {
  metadata: WorkspaceSessionExternal;
  selectedModel: AgentSessionModelSelection | null;
  attach(): Promise<void>;
  /** Releases preparation resources when the import ends, including an abandoned claim. */
  dispose?(): void;
};
/** Names the conversation to import and the scope of the workspace that will own it. */
export type RuntimeSessionImportRequest = SessionRef & {
  sessionScope: AgentSessionRepositoryScope;
};
export type RuntimeSessionImportPort = {
  /** Scans root conversations for one workspace checkout. The host still filters scope. */
  scanSessions(input: {
    runnerId: string;
    workspaceId: string;
    signal: AbortSignal;
  }): AsyncIterable<WorkspaceSessionExternal[]>;
  inspectSession(input: RuntimeSessionImportRequest): Promise<RuntimeSessionImportSource>;
};
