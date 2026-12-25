import type { AgentSessionGoal, RuntimeOperationFailure } from "@openducktor/contracts";
import type { OpencodeSessionContextUsage } from "./opencode-session-runtime-signals";
import type {
  AgentEvent,
  AgentSessionRuntimeSnapshotSource,
  RuntimeSessionAssociation,
} from "@openducktor/core";

export type OpencodeRuntimeSnapshotSource = AgentSessionRuntimeSnapshotSource & {
  runnerId: string;
  workspaceId: string;
  externalSessionId: string;
  workingDirectory: string;
  sessionAssociation: RuntimeSessionAssociation;
  queuedMessages?: Extract<AgentEvent, { type: "user_message" }>[];
  contextUsage?: OpencodeSessionContextUsage | null;
  /** The goal that the read found. Absent: the server has no goals. `null`: no goal. */
  goal?: AgentSessionGoal | null;
};
export type OpencodeRuntimeSnapshotFailure = {
  runnerId: string;
  workspaceId: string;
  externalSessionId: string;
  workingDirectory: string;
  message: string;
  runtimeOperationFailure?: RuntimeOperationFailure;
};
/**
 * A conversation that a read kept, because the caller has its current snapshot. No signal
 * reports a native title, and history has no parked user input, so each read gives them.
 */
export type OpencodeKeptSession = Pick<
  OpencodeRuntimeSnapshotSource,
  "runnerId" | "workspaceId" | "externalSessionId" | "workingDirectory" | "title"
> & { queuedMessages: Extract<AgentEvent, { type: "user_message" }>[] };
/** What the caller of a read shows for a conversation. */
export type OpencodeShownSession = {
  /** The conversation runs, also while a pending approval or question hides that. */
  running: boolean;
  /** The native IDs of the pending approvals. */
  approvals: readonly string[];
};
export type OpencodeRuntimeSnapshotRead = {
  sources: OpencodeRuntimeSnapshotSource[];
  failures: OpencodeRuntimeSnapshotFailure[];
  /** The conversations of the kept roots. Absent: the read kept none. */
  kept?: OpencodeKeptSession[];
};
