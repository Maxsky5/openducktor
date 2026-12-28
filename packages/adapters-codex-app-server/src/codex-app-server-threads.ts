import type { RuntimeSessionAssociation, AgentSessionSummary } from "@openducktor/core";
import type {
  CodexAppServerSessionSource,
  CodexAppServerThread,
  CodexAppServerThreadReadResponse,
  CodexAppServerThreadStatus,
} from "@openducktor/contracts";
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

type CodexSubAgentSessionSource = Exclude<
  CodexAppServerSessionSource,
  "appServer" | "cli" | "exec" | "unknown" | "vscode" | { custom: string } | null | undefined
>;
type CodexThreadSpawnSubAgentSource = Exclude<
  CodexSubAgentSessionSource["subAgent"],
  "review" | "compact" | "memory_consolidation" | { other: string }
>;

const codexTimestampFromSeconds = (value: number): string => new Date(value * 1000).toISOString();

export const codexThreadStatusSnapshot = (
  status: CodexAppServerThreadStatus | CodexAppServerThreadStatus["type"] | undefined,
): CodexThreadStatusSnapshot => {
  if (
    status === undefined ||
    status === "idle" ||
    status === "notLoaded" ||
    status === "systemError"
  ) {
    return { classification: "idle" };
  }
  if (status === "active") return { classification: "running" };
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

const codexThreadSnapshot = (thread: CodexAppServerThread): CodexThreadSnapshot => {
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
  const subAgentSource = codexSubAgentSource(source);
  if (!subAgentSource) {
    return null;
  }
  const threadSpawn = codexSubAgentThreadSpawnSource(subAgentSource);
  if (!threadSpawn) {
    return null;
  }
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
): CodexSubAgentSessionSource | null => {
  switch (source) {
    case null:
    case undefined:
    case "appServer":
    case "cli":
    case "exec":
    case "unknown":
    case "vscode":
      return null;
    default:
      break;
  }
  if ("custom" in source) {
    return null;
  }
  return source;
};

const codexSubAgentThreadSpawnSource = (
  source: CodexSubAgentSessionSource,
): CodexThreadSpawnSubAgentSource["thread_spawn"] | null => {
  switch (source.subAgent) {
    case "review":
    case "compact":
    case "memory_consolidation":
      return null;
    default:
      break;
  }
  if ("other" in source.subAgent) {
    return null;
  }
  return source.subAgent.thread_spawn;
};

const threadSnapshotFromReadResponse = (
  response: CodexAppServerThreadReadResponse | undefined,
): CodexThreadSnapshot | null => (response ? codexThreadSnapshot(response.thread) : null);

export const requireThreadSnapshotFromReadResponse = (
  response: CodexAppServerThreadReadResponse | undefined,
  action: string,
  externalSessionId: string,
): CodexThreadSnapshot => {
  const threadSnapshot = threadSnapshotFromReadResponse(response);
  if (!threadSnapshot) {
    throw new Error(
      `Codex ${action} response for thread '${externalSessionId}' is missing thread status.`,
    );
  }
  return threadSnapshot;
};
