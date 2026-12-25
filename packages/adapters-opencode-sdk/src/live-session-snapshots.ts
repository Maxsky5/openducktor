import type {
  AgentSessionAuthorizedRoot,
  AgentSessionGoal,
  AgentSessionLiveRef,
  RuntimeOperationFailure,
} from "@openducktor/contracts";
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
export type OpencodeRuntimeSnapshotRead = {
  sources: OpencodeRuntimeSnapshotSource[];
  failures: OpencodeRuntimeSnapshotFailure[];
  /**
   * The linked conversations that this read left out, and then their known children. Absent: the
   * read has every linked conversation.
   */
  unread?: AgentSessionLiveRef[];
};
/** One turn of a refresh. The live events of all conversations pass between two turns. */
export type OpencodeRefreshTurn = {
  /** Picks the linked conversations of this turn. */
  reads: (root: AgentSessionAuthorizedRoot) => boolean;
  /** The conversations that an earlier turn of the refresh read. */
  read: ReadonlySet<string>;
  /** The conversations that failed in an earlier turn. No later turn tries them again. */
  failed: ReadonlySet<string>;
  /**
   * The start of the refresh, by `performance.now()`. The read does not bring back a turn, an
   * approval, or a question that a live event ended after it.
   */
  refreshStartedAt: number;
  /** Runs when the read starts, after the listener applied every earlier event. */
  onStart: () => void;
};
