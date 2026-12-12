import type { SessionRef } from "@openducktor/core";
import type { CodexSessionState } from "./types";

export const codexSessionRef = (session: CodexSessionState): SessionRef => ({
  externalSessionId: session.threadId,
  runnerId: session.runnerId,
  workspaceId: session.workspaceId,
  runtimeKind: session.summary.runtimeKind,
  workingDirectory: session.workingDirectory,
});
