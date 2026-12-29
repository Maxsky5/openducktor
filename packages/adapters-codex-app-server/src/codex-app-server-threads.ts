import type { RuntimeSessionAssociation, AgentSessionSummary } from "@openducktor/core";
import type {
  CodexAppServerSessionSource,
  CodexAppServerThread,
  CodexAppServerThreadStatus,
} from "@openducktor/contracts";
import { isPlainObject } from "./codex-app-server-shared";
import type {
  CodexSessionState,
  CodexThreadForkResult,
  CodexThreadResumeResult,
  CodexThreadStartResult,
} from "./types";

export const extractThreadId = (
  response: CodexThreadStartResult | CodexThreadResumeResult | CodexThreadForkResult,
) => ({
  externalSessionId: response.thread.id,
  startedAt: codexTimestampFromSeconds(response.thread.createdAt),
});

export const toSessionSummary = (input: {
  externalSessionId: string;
  workingDirectory: string;
  startedAt: string;
  title: string | undefined;
  sessionAssociation: RuntimeSessionAssociation;
  status: AgentSessionSummary["status"];
}): AgentSessionSummary => {
  const summary: AgentSessionSummary = {
    externalSessionId: input.externalSessionId,
    runtimeKind: "codex",
    workingDirectory: input.workingDirectory,
    sessionAssociation: input.sessionAssociation,
    startedAt: input.startedAt,
    status: input.status,
  };
  if (input.title) {
    summary.title = input.title;
  }
  return summary;
};

export type CodexThreadStatusSnapshot = {
  classification: import("@openducktor/core").AgentSessionActivity;
};

type CodexThreadSnapshot = {
  startedAt: string;
  title: string;
  status: CodexThreadStatusSnapshot;
};

type CodexSubAgentSourceMetadata = {
  parentThreadId: string;
  depth: number;
  agentPath: string | null;
  agentNickname: string | null;
  agentRole: string | null;
};

type CodexSubAgentSessionSource = Extract<CodexAppServerSessionSource, { subAgent: unknown }>;

const codexTimestampFromSeconds = (value: number): string => new Date(value * 1000).toISOString();

export const codexThreadStatusSnapshot = (
  status: CodexAppServerThreadStatus,
): CodexThreadStatusSnapshot => {
  // Native turn events carry the error. A failed turn can still accept input.
  if (status.type !== "active") {
    return { classification: "idle" };
  }
  if (status.activeFlags.includes("waitingOnApproval")) {
    return { classification: "waiting_for_permission" };
  }
  if (status.activeFlags.includes("waitingOnUserInput")) {
    return { classification: "waiting_for_question" };
  }
  return { classification: "running" };
};

/** The activity of the session that Codex reported last. */
export const codexSessionRuntimeActivity = (
  session: Pick<CodexSessionState, "liveStatus" | "summary">,
): CodexThreadStatusSnapshot["classification"] =>
  session.liveStatus?.classification ??
  (session.summary.status === "running" || session.summary.status === "starting"
    ? "running"
    : "idle");

export const codexThreadSnapshot = (thread: CodexAppServerThread): CodexThreadSnapshot => {
  const title = thread.name?.trim() || thread.preview.trim() || `Codex ${thread.id}`;
  return {
    startedAt: codexTimestampFromSeconds(thread.createdAt),
    title,
    status: codexThreadStatusSnapshot(thread.status),
  };
};

export const codexSubAgentSourceMetadata = (
  source: CodexAppServerSessionSource | null | undefined,
): CodexSubAgentSourceMetadata | null => {
  const subAgent = codexSubAgentSource(source)?.subAgent;
  if (!isPlainObject(subAgent) || !("thread_spawn" in subAgent)) {
    return null;
  }
  const threadSpawn = subAgent.thread_spawn;
  return {
    parentThreadId: threadSpawn.parent_thread_id,
    depth: threadSpawn.depth,
    agentPath: threadSpawn.agent_path,
    agentNickname: threadSpawn.agent_nickname,
    agentRole: threadSpawn.agent_role,
  };
};

export const codexSubAgentSource = (
  source: CodexAppServerSessionSource | null | undefined,
): CodexSubAgentSessionSource | null =>
  isPlainObject(source) && "subAgent" in source ? source : null;
