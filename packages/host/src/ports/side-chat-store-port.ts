import type {
  AgentChatRef,
  AgentSessionRecord,
  HandoffContextPrefix,
  HandoffNativeSession,
  SideChat,
  RunnerWorkspaceRef,
  WorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";
import type { RuntimeOwnershipScope } from "./workspace-session-store-port";

export type SideChatCopy = {
  partialHistory: boolean;
  context:
    | {
        source: HandoffNativeSession;
        throughMessageId: string;
        throughPartId?: string | undefined;
        visibleBytes: number;
        digest: string;
      }
    | { member: HandoffNativeSession; prefix: HandoffContextPrefix };
};
export type SideChatRow = {
  workspaceId: string;
  id: string;
  parent: AgentChatRef;
  child: AgentChatRef;
  firstMessageId: string | null;
  taskTitle?: string;
  copy?: SideChatCopy;
};

type SideChatListFilter = {
  taskIds: readonly string[];
  chats: boolean;
};

type Result<A> = Effect.Effect<A, TaskStoreError>;
type Ref = WorkspaceRef & { id: string };
export type SideChatStorePort = {
  stage(id: string): void;
  unstage(id: string): void;
  create(input: {
    id: string;
    parent: AgentChatRef;
    child: AgentChatRef;
    session: AgentSessionRecord | WorkspaceSession;
    ownershipScope: RuntimeOwnershipScope;
    copy?: SideChatCopy | undefined;
  }): Result<SideChat>;
  list(scope: WorkspaceRef, filter?: SideChatListFilter): Result<SideChat[]>;
  get(input: Ref): Result<SideChat>;
  find(chat: AgentChatRef): Result<SideChatRow | null>;
  findBySession(input: RunnerWorkspaceRef & HandoffNativeSession): Result<SideChatRow | null>;
  accept(input: Ref & { firstMessageId: string; copy?: SideChatCopy | undefined }): Result<boolean>;
  setTitle(
    input: Ref & { title: string } & (
        | { action: "rename" }
        | { action: "automatic" | "regenerate"; expectedTitle: string }
      ),
  ): Result<void>;
  publish(input: Ref): Result<void>;
  /** Returns true if this update belongs only on the side chat stream. */
  publishWorkspaceUpdate(scope: WorkspaceRef, record: WorkspaceSession): Result<boolean>;
  discard(input: Ref): Result<void>;
};
