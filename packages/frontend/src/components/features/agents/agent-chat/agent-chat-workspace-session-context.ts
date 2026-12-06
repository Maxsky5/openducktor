import { createContext, use } from "react";

/** The workspace session that a chat shows. A Workflow designer card opens the editor with it. */
export type ChatWorkspaceSession = { readonly workspaceId: string; readonly sessionId: string };

export const ChatWorkspaceSessionContext = createContext<ChatWorkspaceSession | null>(null);
export const useChatWorkspaceSession = () => use(ChatWorkspaceSessionContext);
