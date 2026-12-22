import { AgentRuntimeQueryError } from "@openducktor/core";
import { codexSubAgentSourceMetadata } from "./codex-app-server-threads";
import { codexSubagentAgentNames, type CodexSubagentNames } from "./codex-subagent-link-state";
import type { CodexAppServerAdapterOptions, CodexAppServerClient } from "./types";

export type CodexSubagentScope = {
  parentThreadId: string;
  workingDirectory?: string;
};

/** The name fields of a child thread that Codex gives in `thread/read`. */
export type CodexSubagentProfile = Pick<
  CodexSubagentNames,
  "threadName" | "agentNickname" | "agentRole"
>;

export const readCodexSubagentProfile = async (
  client: CodexAppServerClient,
  childThreadId: string,
  scope: CodexSubagentScope,
  directoriesMatch: CodexAppServerAdapterOptions["directoriesMatch"],
): Promise<CodexSubagentProfile> => {
  const { thread } = await client.threadRead({ threadId: childThreadId, includeTurns: false });
  const source = codexSubAgentSourceMetadata(thread.source);
  if (
    thread.id !== childThreadId ||
    (thread.parentThreadId ?? source?.parentThreadId) !== scope.parentThreadId ||
    (source && source.parentThreadId !== scope.parentThreadId) ||
    (scope.workingDirectory !== undefined &&
      !(await directoriesMatch(thread.cwd, scope.workingDirectory)))
  ) {
    throw new AgentRuntimeQueryError(
      "scope_mismatch",
      `Codex subagent metadata for '${childThreadId}' does not match its parent and working directory. Reload the matching session.`,
    );
  }
  return {
    ...(thread.name && { threadName: thread.name }),
    ...codexSubagentAgentNames(thread, source),
  };
};
