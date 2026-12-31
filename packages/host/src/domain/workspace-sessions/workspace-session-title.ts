import {
  type AcceptedAgentUserMessage,
  sessionNameText,
  type WorkspaceSession,
} from "@openducktor/contracts";

export const runtimeTitle = (
  session: Pick<WorkspaceSession, "generatedTitle" | "manualTitle">,
): string | null => session.manualTitle?.trim() || session.generatedTitle || null;

/** The title that the host shows for a chat: its runtime title, or "Untitled session". */
export const displayTitle = (
  session: Pick<WorkspaceSession, "generatedTitle" | "manualTitle">,
): string => runtimeTitle(session) ?? "Untitled session";

/**
 * Plans the runtime rename for a Workspace Session title change.
 * Returns null when the title stays the same or the session is not bound to a runtime session.
 */
export const planRuntimeTitleRename = (
  session: Pick<WorkspaceSession, "externalSessionId" | "generatedTitle" | "manualTitle">,
  nextTitle: string | null,
): { externalSessionId: string; title: string } | null =>
  session.externalSessionId !== null && nextTitle !== null && nextTitle !== runtimeTitle(session)
    ? { externalSessionId: session.externalSessionId, title: nextTitle }
    : null;

/** The user input that names a chat and marks its activity: a message or a goal objective. */
export type AcceptedUserInput = { readonly text: string; readonly occurredAt: number };

/** A `/goal` message names the chat by its objective. */
export const acceptedMessageInput = (message: AcceptedAgentUserMessage): AcceptedUserInput => ({
  text: sessionNameText(message.parts),
  occurredAt: Date.parse(message.timestamp),
});
