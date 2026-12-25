import type {
  AgentChatHandoffSendInput,
  AgentChatRef,
  AgentMessageTarget,
  AgentSessionLiveRef,
  AgentSessionScope,
  AgentSessionUserMessagePart,
  HandoffContextPrefix,
  HandoffLink,
  HandoffNativeSession,
  RuntimeProfileId,
  RuntimeSessionScope,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type {
  AgentSessionLiveControlPort,
  AgentSessionLiveStateService,
} from "./agent-session-live-state-service";
import type { AgentSessionOperationPolicy } from "./agent-session-operation-policy";
import type { HandoffPrefixDigest } from "./runtime-handoff-history";
import type { HandoffCommit } from "./runtime-handoff-settlement";

export type RuntimeHandoffOwner = {
  record?:
    | import("@openducktor/contracts").WorkspaceSession
    | import("@openducktor/contracts").AgentSessionRecord;
  scope: RuntimeSessionScope;
  prepareSend: Effect.Effect<string, HostError>;
  requireWritable: Effect.Effect<void, HostError>;
  links: HandoffLink[];
  active: HandoffNativeSession;
};

export type RuntimeHandoffCommandDependencies = {
  /** The runner of the chat sessions. */
  runnerId: string;
  sideChats?: import("./side-chat-commands").SideChatCommands;
  runtime: Pick<
    AgentSessionLiveStateService,
    "list" | "read" | "sendUserMessage" | "releaseSession" | "publishOperation" | "retainOperation"
  >;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  readHistory: (
    target: AgentMessageTarget & { runtimeProfileId?: RuntimeProfileId | undefined },
  ) => ReturnType<AgentRuntimeQueryPort["loadSessionHistory"]>;
  subagents?: Pick<
    import("../subagents/subagent-coordinator").SubagentCoordinator,
    "prepareHandoff" | "rebind" | "family"
  >;
  creation: {
    startSession: (
      request: Parameters<AgentSessionLiveControlPort["startSession"]>[0],
      inheritFrom?: string,
    ) => ReturnType<AgentSessionLiveControlPort["startSession"]>;
  };
  worktreeReads: Pick<TaskSessionLifecycleCoordinator, "runWorktreeRead">;
  resolveOwner: (chat: AgentChatRef) => Effect.Effect<RuntimeHandoffOwner, HostError>;
  withRootLock: ReturnType<
    typeof import("./session-operation-owner").createSessionOperationOwner
  >["withRootLock"];
  /** Waits for the first start of a runtime profile, before the handoff takes its locks. */
  waitForRuntimeStart: (runtimeProfileId: RuntimeProfileId) => Effect.Effect<void>;
  requireDestinationAdmission: (
    runtimeKind: HandoffNativeSession["runtimeKind"],
    runtimeProfileId?: RuntimeProfileId,
  ) => Effect.Effect<void, HostError>;
  policyFor: (scope: AgentSessionScope) => Pick<AgentSessionOperationPolicy, "run">;
  resolveParts: (
    parts: AgentSessionUserMessagePart[],
  ) => Effect.Effect<AgentSessionUserMessagePart[], HostError>;
  ensureNoScheduledWork: (refs: readonly AgentSessionLiveRef[]) => Effect.Effect<void, HostError>;
  checkActiveMember: (target: AgentMessageTarget) => Effect.Effect<void, HostError>;
  readDestinationBudget: (
    target: AgentMessageTarget,
    model: AgentChatHandoffSendInput["destination"],
    contextWindow: number | undefined,
  ) => Effect.Effect<{ contextWindow: number | undefined; usedTokens: number }, HostError>;
  readStagedHistory: (
    target: AgentMessageTarget,
  ) => ReturnType<AgentRuntimeQueryPort["loadSessionHistory"]>;
  readPrefix: (
    ref: AgentSessionLiveRef & { sessionScope?: AgentSessionScope | undefined },
    candidate?: HandoffContextPrefix,
  ) => Effect.Effect<{ firstMessageId: string; receipt: HandoffContextPrefix } | null, HostError>;
  commit: HandoffCommit;
  publishOwner: (chat: AgentChatRef) => Effect.Effect<void, HostError>;
  digestPrefix: HandoffPrefixDigest;
  admission: {
    create: (runtime: HandoffNativeSession["runtimeKind"], key: string) => string;
    matches: (
      runtime: HandoffNativeSession["runtimeKind"],
      key: string,
      messageId: string,
    ) => boolean;
  };
};
