import type { WorkspaceSession } from "@openducktor/contracts";
import { workspaceSessionSystemPrompt } from "@openducktor/workflows";
import { resolveWorkspaceSessionSystemPrompt } from "./workspace-session-role";

/**
 * The system prompt of a chat: the prompt of its role, then the session tools guidance. Every
 * path that starts, resumes, forks, hands off, or sends to a chat uses it.
 */
export const chatSystemPrompt = (session: Pick<WorkspaceSession, "roleSnapshot">): string =>
  workspaceSessionSystemPrompt(resolveWorkspaceSessionSystemPrompt(session.roleSnapshot));
