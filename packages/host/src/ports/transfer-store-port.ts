import type { Effect } from "effect";
import type {
  GitTargetBranch,
  TransferModel,
  TransferMove,
  TransferOwner,
  TransferProblem,
  TransferReview,
  WorkspaceSessionExecutionTarget,
} from "@openducktor/contracts";
import type { TransferFile, TransferNative } from "@openducktor/contracts/runner-link";
import type { TaskStoreError } from "./task-repository-ports";
import type { WorkspaceRuntimeSessionOwner, WorktreeOrigin } from "./workspace-session-store-port";

export type TransferMember = TransferNative & {
  memberId: string;
  title: string;
  model: TransferModel | null;
  agent?: string | null;
  draft?: boolean;
  chatId?: string;
};

export type TransferFamily = {
  owner: TransferOwner;
  ids: string[];
  runnerId: string;
  title: string;
  sourceTarget: WorkspaceSessionExecutionTarget | undefined;
  comparison: GitTargetBranch | null;
  origin: WorktreeOrigin | null;
  members: TransferMember[];
  handoffProfiles: { sourceRuntimeProfileId: string; targetRuntimeProfileId: string }[];
  queue: { revision: string; files: TransferFile[] };
};

export type TransferCommit = {
  review: TransferReview;
  /** The folder of the moved sessions on the target. */
  targetDirectory: string;
  expected: TransferFamily;
  native: TransferNative[];
  paths: ReadonlyMap<string, string>;
};

type Stored<A> = Effect.Effect<A, TaskStoreError>;
export interface TransferStorePort {
  requireTaskNotMoving(task: { workspaceId: string; taskId: string }): Stored<void>;
  family(owner: TransferOwner): Stored<TransferFamily>;
  sessionOwners(runnerId: string, ids: string[]): Stored<WorkspaceRuntimeSessionOwner[]>;
  list(workspaceId?: string): Stored<TransferMove[]>;
  begin(move: TransferMove): Stored<void>;
  advance(move: TransferMove): Stored<void>;
  commit(move: TransferMove, changes: TransferCommit): Stored<TransferMove>;
  rollback(
    move: TransferMove,
    decision: "cancelled" | "failed",
    problem: TransferProblem,
  ): Stored<TransferMove>;
  acknowledge(
    move: TransferMove,
    side: "source" | "target",
    status: Omit<TransferMove["cleanup"][number], "runnerId"> | null,
  ): Stored<void>;
}
